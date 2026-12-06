---
title: "在单卡 4090 D 上给 Strata 手搓 NVMe L3 KV Cache"
slug: "strata-nvme-l3-kv-cache"
date: "2026-12-07T06:55:00+08:00"
tags: ["cuda", "io_uring", "nvme", "kv-cache", "strata", "qwen4"]
description: "受 MiniMax-AI/MFlashKV 启发，在单卡 RTX 4090 D 上用 Linux io_uring 和固定 16 MiB pinned staging slab 为 Strata 实现 NVMe L3 KV Cache（PR #8512）。近 256K 跨重启恢复缩至 2 秒、1M 上下文从 5.4 分钟压到 7.95 秒，现网 3 并发稳跑 389.74 tok/s。"
---

MiniMax 开源了 GPU 直连 NVMe 的 KV Cache 引擎 `MiniMax-AI/MFlashKV`，我第一时间去翻了源码，想给单卡 RTX 4090 D 上的 Strata 摘个果子。拆开一看，三个硬门槛直接把消费级单机堵死了：要 Hopper（`SM90+`）GPU，要 DOCA 3.4 GPUNetIO 加 RoCEv2 ConnectX RDMA 网卡，还得解绑原生驱动独占一块离线裸 NVMe 盘。

但我确实需要硬盘级 KV Cache——服务重启后不用重新冷 prefill，几十个长会话也能留着上下文。既然代码搬不过来，干脆只借它“固定块 + 两阶段异步流水”的思路，在 Strata 现有底座上用 Linux `io_uring` 加固定 16 MiB pinned staging slab 写了一套单机消费级实现，最后提了 PR `#8512` 并推上了现网。

## 不碰裸盘和 RDMA 的两阶段改造

整个改动分了两期，净增 1,701 行代码。

### 持久化前缀索引与冷热池

第一期先把盘落稳。用递推 SHA-256 前缀索引加逐项 token 和图像键最终比对，把跨会话共享的 root 前缀物化成独立不可变的 V1 文件，不同会话共享系统前缀时可以直接复用。

每次落盘都带完整的部署 manifest SHA-256 校验（覆盖模型权重、PLE、量化、RoPE、tokenizer、chat template 和视觉文件），通过原子 `fsync + rename` 提交，避免读到半截坏文件。同时补齐了安静期主动落盘（idle writer）、带时间上限的 QUIT drain，以及低 RAM 时直接写冷层的路径，配 16 个 RAM 停放 slot 和 128 GiB NVMe 配额与 LRU 淘汰。

### `io_uring` 异步分块恢复

第二期（`STRATA_SESSION_READ=async`）借鉴 `MFlashKV` 的固定块流水思路，把原来同步读整个快照文件拆成 Linux `io_uring` 的 4 MiB 分块异步读（非 Linux 或不支持的环境平滑回退到 worker `pread` 或同步读）。

内存里预分配固定 4 个 4 MiB（共 16 MiB）对齐的 pinned staging slab。这样下一块 NVMe 读盘就能和当前块的 CRC 校验、host pool 填充以及 `cudaMemcpyAsync`（GDN、PLE、indexer 和驻留页 H2D）并行重叠，全部校验通过后才原子发布状态。

{{< mermaid >}}
flowchart LR
    NVMe["NVMe V1 Snapshot (4 MiB chunks)"] -->|"io_uring async read"| Slab["4x4 MiB Pinned Staging Slab"]
    Slab -->|"overlap with next chunk"| CRC["CRC Verify"]
    CRC --> Host["Host Pool Fill"]
    CRC --> H2D["cudaMemcpyAsync H2D (GDN / PLE / Indexer / Resident)"]
    Host --> Publish["Atomic State Publish"]
    H2D --> Publish
{{< /mermaid >}}

## 120 次冷盘实测与 1M 上下文冒烟

测试机是单卡 RTX 4090 D（24 GB 显存）、125 GB 内存、KIOXIA EXCERIA PLUS G3 NVMe（4 MiB `O_DIRECT` 顺序读 3,272 MiB/s、写 3,329 MiB/s），模型为 `Qwen4-35B-A3B`（`UD-IQ3_XXS`）配 `DFlash2 Q8_0`。32K、128K、近 256K 三档每档跑 20 次冷盘 A/B，共 120 组样本，仅补算 5 个未命中 token，前 64 个输出 token 与冷 prefill 逐 token 一致：

| 上下文规模 | 冷 prefill | RAM 恢复 | 同步 SSD (P50 / P95) | `io_uring` (P50 / P95) | 相比冷 prefill |
| :--- | :---: | :---: | :---: | :---: | :---: |
| 32K（32,704 tok） | 4,761 ms | 53.7 ms | 491.5 / 519.3 ms | 313.8 / 325.8 ms | 15.2× |
| 128K（131,008 tok） | 19,727 ms | 89.7 ms | 1,496.7 / 1,519.7 ms | 967.8 / 1,077.6 ms | 20.4× |
| 近 256K（262,048 tok） | 44,419 ms | 137.7 ms | 3,045.6 / 3,068.7 ms | 2,011.0 / 2,044.4 ms | 22.1× |

相比同步读盘，`io_uring` 把三档的 P95 延迟又砍掉了 29% 到 37%。近 256K 场景下，峰值 RSS 也从 41.72 GiB 降到了 38.63 GiB。

顺手还跑了一把 1M 上下文冒烟（约 100 万 prompt tokens，V1 快照 12.9 GB）：冷 prefill TTFT 要 321.92 秒（5.4 分钟），跨重启同步 SSD 降到 13.65 秒，开 `io_uring` 进一步压到 7.95 秒（40.5× 加速，峰值 RSS 从 79.95 GiB 降到 70.09 GiB，同样只补算 5 个 token）。这里也如实交代一条边界：1M 下同步与异步 SSD 输出彼此完全一致，但从第 19 个 token 起和 1M 冷 prefill 出现分歧，32K、128K 和 256K 则全部逐 token 一致，这条已经写进 PR 说明里。

## 现网效果

现在这台 4090 D 的 8080 端口已经跑着 3 并发 + `DFlash2 Q8_0` + 128 GiB 持久化 NVMe L3 + `STRATA_SESSION_READ=async`。10,240 个专家全驻显存，3 路并发 SSE 聚合 389.74 tok/s，没有串味。

拿一条 34,065 token 的长请求实测重启恢复：服务重启后直接复用 34,060 tokens，`io_uring` 读盘加校验和 H2D 总耗时 495.9 ms，首字延迟从 4.04 秒降到 0.55 秒。日常挂 6 到 10 个 coding agent 错峰跑，几十个长会话跨重启不丢上下文。

没有 Hopper，也没有 RDMA 和裸盘，单张 4090 D 照样能跑硬盘级 KV Cache，也算是旧时王谢堂前燕，飞入寻常百姓家了。

## 相关链接

- 上游 PR：[Niko1221/Strata#8512](https://github.com/Niko1221/Strata/pull/8512)
- 灵感来源：[MiniMax-AI/MFlashKV](https://github.com/MiniMax-AI/MFlashKV)

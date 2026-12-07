---
title: "用 OpenZL 静态 Profile 压缩 Strata NVMe L3 KV Cache"
slug: "strata-nvme-l3-openzl-profile"
date: "2026-12-07T08:30:00+08:00"
tags: ["openzl", "zstd", "io_uring", "nvme", "kv-cache", "strata"]
description: "在单卡 RTX 4090 D 上用 OpenZL 原生框架定制 9.2 KB 静态 256-channel 推理 KV 压缩 Profile，搭配 8-worker io_uring 流水接入 Strata NVMe L3。省盘率几乎翻倍于 Zstd 1，近 256K 恢复 TTFT P50 再降 24.4%、P95 降 6.8%，63 组实测 100% 逐 token 一致。"
---

把 NVMe L3 KV Cache 跑起来后，我很快盯上了硬盘空间：1M 上下文的 V1 快照要占 12.9 GB，能不能顺手压一压？先拿通用的 `Zstd 1` 试了一把，结果很骨感。真实长上下文快照里 INT8 K/V 占了一半以上，信息熵高达 7.5 bit/B，黑盒压缩只省下 6.24% 到 6.52% 的空间，4-worker 下长上下文的 P95 尾延迟反而涨了 11.6% 到 15.8%。

通用算法看不懂张量结构，硬压只会白烧 CPU。既然这样，干脆不魔改 `OpenZL` 本身，直接把它当框架用：按引擎版本定好 schema，给 Strata 定制一套专属的推理 KV 压缩 Profile。

## 9.2 KB 静态 256-channel Profile

用一份 637.63 MiB 的真实 34K V1 快照离线跑了四套方案对比：

| 方案 | 省盘比例 | 解压吞吐 | 备注 |
| :--- | :---: | :---: | :--- |
| 通用 `Zstd 1` | 11.80% | 1,797 MiB/s（单核） | 黑盒通用压缩 |
| 基础 `OpenZL typed` | 15.85% | 1,017 MiB/s（单核） | 基础类型感知 |
| `OpenZL` 256-channel 静态固定图 | 24.50% | 5,043 MiB/s（4 核） | 序列化 Profile 仅 9,248 B，零外部 schema 依赖 |
| `OpenZL` 容量 Selector 档 | 30.83% | 5,279 MiB/s（8 核） | 偏容量优先 |

这里有个挺反直觉的实测结果：跑 OpenZL Trainer 折腾一圈，只比静态固定图多省 0.217% 的空间，反而拖慢了解压速度。最后直接选了这套静态固定图，序列化出来的 Profile 只有 9.2 KB，解压端不依赖任何外部 schema，逐字节校验全部通过，4 核解压轻松盖过本机 NVMe 3,272 MiB/s 的顺序读速。

{{< mermaid >}}
flowchart LR
    V1["NVMe Compressed V1 Snapshot"] -->|"io_uring 4 MiB chunks"| Workers["8-Worker OpenZL Static 256-ch Decode"]
    Workers -->|"9.2 KB built-in profile"| Slab["Pinned Staging Slab + CRC"]
    Slab --> H2D["cudaMemcpyAsync H2D + Host Pool"]
    H2D --> Ready["Atomic State Publish"]
{{< /mermaid >}}

## 8-worker 端到端实测

把静态固定图 Profile 接进 `io_uring` 异步恢复流水，在 RTX 4090 D + i9-14900KF 上跑了 63 组端到端冷盘实测（向后兼容未压缩 V1 快照混读，63/63 全部 100% 复现前 64 个 greedy token）：

| 上下文规模 | 省盘比例 | 8-worker TTFT P50（对比未压缩 `io_uring`） | 8-worker TTFT P95（对比未压缩 `io_uring`） |
| :--- | :---: | :---: | :---: |
| 32K | 11.76% | -13.9% | -6.0% |
| 128K | 11.52% | -19.4% | +3.3% |
| 近 256K | 11.38% | -24.4% | -6.8% |

对比之前 `Zstd 1` 只有 6% 出头的省盘率，这套静态 Profile 直接把省盘收益拉到了近两倍；更关键的是切到 8-worker 后，压住了解压抖动，最大一档上下文的 P50 和 P95 相比未压缩 `io_uring` 双双下降，彻底抹掉了 4-worker 时的尾延迟抬升。

这套静态 Profile + 8-worker 方案已经切到线上服务，独立 Draft PR（`#8529`）也基于 `#8512` 往上游提了。黑盒压缩压不动高熵 KV，把数据结构亮给压缩框架，空间和速度反而能一起赚回来。

## 相关链接

- OpenZL 压缩 PR：[Niko1221/Strata#8529](https://github.com/Niko1221/Strata/pull/8529)
- 前置 PR（NVMe L3 KV Cache）：[Niko1221/Strata#8512](https://github.com/Niko1221/Strata/pull/8512)
- OpenZL：[facebook/openzl](https://github.com/facebook/openzl)

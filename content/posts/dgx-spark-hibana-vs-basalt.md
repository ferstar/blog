---
title: "在 DGX Spark 上实测 Hibana 推理框架对比 Basalt"
slug: "dgx-spark-hibana-vs-basalt"
date: "2026-12-06T20:25:00+08:00"
tags: ["dgx-spark", "gb10", "hibana", "basalt", "qwen4", "benchmark"]
description: "在 DGX Spark（GB10）上用同源 Qwen4-35B-A3B NVFP4 和 DFlash2 权重实测 sharar-project/hibana 对比 Basalt。Hibana 仅在 1.3K 输入 TTFT 上占优，单路 decode、内存占用和冷启动稳定性均不如 Basalt，测完继续保留 Basalt。"
---

刚把 DGX Spark（GB10）从 Strata 切到 Basalt NVFP4 稳跑 Qwen4-35B-A3B，又刷到一个专攻 GB10 的新推理框架 `sharar-project/hibana`（原名 Sharar）。主页标语写得很响：“Tailored to the model. Tuned to the machine. Built for agents.”，论文、博客、FlashInfer、Triton、CuTe、手写 CUDA、SSD 前缀缓存一整套全挂上了。

手头正好有现成的 RadixArk Qwen4-35B-A3B NVFP4 和 DFlash2 权重，我直接零拷贝复用，在同一台 Spark 上把 Hibana 拉起来，和现网的 Basalt 正面跑了一轮对照。

## 冷启动与 slot 预热的坑

还没开始测速，启动阶段就先卡了一轮。第一次启动加载权重花了 91 秒，接着 FlashInfer 两组内核和 draft 词表 CUDA 扩展先后触发 JIT 编译，跑到 330 秒还没就绪，按停机时限直接退出了。

把已编译产物缓存下来复测，又撞上一个能稳定复现的 bug：以 2 个 slot 启动 Qwen4/DFlash2 时，预热阶段同时保留了三个请求，直接报 `draft request capacity exceeded`。换回默认 4 slot 才顺利跑通，但即便有 JIT 缓存，权重加载仍要 79 秒、HTTP 就绪 97.14 秒。对比之下，Basalt 从启动到模型 loaded 只要 41 秒，权重加载日志约 5 秒。

## 同源权重正面对比 Basalt

两边硬件相同，模型源都是 RadixArk Qwen4-35B-A3B NVFP4（`7d83fac3`），drafter 都是 DFlash2（`cb9d9b21`），最大上下文均设 262,144，请求正文一致、温度 0、关闭思考。Basalt 跑本地打包加现网 2 slot 配置；Hibana 走自带分片加载、`fast` profile、默认 4 slot 并关闭 SSD，客户端最多发两路（单流输出 128 token，双路各 256 token）：

| 测试项 | Basalt | Hibana |
| :--- | :---: | :---: |
| 约 50 token（TTFT / decode） | 267 ms / 98.8 tok/s | 385 ms / 74.0 tok/s |
| 约 1.3K token（三次中位 TTFT / decode） | 494 ms / 99.5 tok/s | 225 ms / 92.1 tok/s |
| 约 1.3K token（有效 prefill，输入 token / TTFT） | 2,693 tok/s | 5,961 tok/s |
| 约 8.3K token（首次无缓存 TTFT / decode） | 2.06 s / 87.6 tok/s | 8.51 s / 84.5 tok/s |
| 约 8.3K token（有效 prefill，输入 token / TTFT） | 4,044 tok/s | 981 tok/s |
| 两路 1.3K 聚合输出（两轮中位数） | 110.4 tok/s | 113.0 tok/s |
| GPU 进程内存 | 31.2 GiB 稳态 | 40.6 GiB 就绪，42.4 GiB 峰值 |

Hibana 唯一拿得出手的是中短输入的 prefill：1.3K 首次跑完 1.53 s 后，后两次中位 TTFT 压到了 Basalt 的一半不到，有效 prefill 达到 Basalt 的两倍以上；重复发送同一条 8.3K 请求也能命中进程内前缀缓存（8,320 / 8,343 token），TTFT 降到 562 ms。

其他几项基本都落后于 Basalt。50 token 短请求的 TTFT 和 decode 都慢于 Basalt；1.3K 和 8.3K 的单路 decode 全都略慢；双路并发基本持平。8.3K 首次无缓存冲到 8 秒多，是因为请求期间触发了稀疏 NVFP4 内核的 cubin 编译。

内存开销差距更大。Hibana 就绪时 PyTorch 就占了 39.88 GiB，其中权重 20.53 GiB、KV 页 2.66 GiB，光循环状态池就占了约 14.3 GiB，实测峰值比 Basalt 稳态多出 11 GiB 以上。

测完直接停掉 Hibana，切回 Basalt。宣传页写得天花乱坠，真拉到同一台 GB10 上拿同源权重跑一圈，现阶段还是 Basalt 扛打得多。

## 相关链接

- Hibana 仓库：[sharar-project/hibana](https://github.com/sharar-project/hibana)
- Basalt 仓库：[Maxrio9/Qwen4-Basalt-NVFP4](https://github.com/Maxrio9/Qwen4-Basalt-NVFP4)

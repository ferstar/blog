---
title: "在单卡 RTX 4090 D 上把 Strata 三路并发从 340 提到 527 tok/s"
slug: "rtx4090d-strata-340-to-527"
date: "2026-12-13T12:10:00+08:00"
tags: ["rtx4090d", "strata", "cuda", "qwen4", "dflash2", "cupti", "inference"]
description: "在单卡 24GB RTX 4090 D（GSQ-RCO 3.25 bpw + BF16 视觉 + 256K 上下文 + 3-slot + DFlash2）上，通过多 slot QSA 批处理、DFlash2 六列共享词表头与干线 GEMM 合批、GDN 提交合批和动态草稿行分配，将三路并发聚合吞吐从 340.26 提到 527.04 tok/s（+54.89%）。"
---

上一篇在 24GB RTX 4090 D 上定版了 `GSQ-RCO 3.25 bpw` 加 BF16 视觉，三路并发聚合跑在 340 tok/s 上下。单看数字已经能用，但顺手瞄了一眼功耗监控，发现一个有意思的现象：跑 131K 长上下文 prefill 时，整卡功耗死死贴在 420–423.6 W（逼近 425 W 功耗墙）；一进 decode，功耗直接掉到 345–370 W。

拿 CUPTI 抓完 profile 才看明白，单路 `Q6_K` 已经吃到了 915 GB/s，达到 4090 D GDDR6X 理论带宽（1,008 GB/s）的 90.8%。单路已经撞在显存带宽墙上，继续硬抠单路收益很有限，真正的空间在三路并发的调度开销和合批效率。

接下来从上游原版（`2855160a`）出发，在同模型、同 256K 上下文、同 3-slot + DFlash2 配置下连续做了几轮引擎优化，最终把线上版本（`8e171f0f`）的三路聚合吞吐推过 527 tok/s，所有改动已整理为 4 条 commit 开源在 [ferstar/Strata (`feat/ad102-4090d-opt`)](https://github.com/ferstar/Strata/tree/feat/ad102-4090d-opt)。

## 为什么单路卡在 370 W，优化重心必须转向多路合批

decode 阶段是典型的 memory-bound。CUPTI 实测单路 `Q6_K` 权重读取已经占掉九成显存带宽，GPU 计算单元大部分时间在等显存搬数据，所以功耗顶不到 425 W 墙。

反过来，三路并发（`--batch 3`）下原本的聚合吞吐甚至还不如单路，说明多 slot 之间不仅没吃满计算复用，还被大量的 kernel launch 和小矩阵碎片拖慢了。

优化主要落在四件事上：

1. 多 slot QSA 批处理：把原本逐 slot 零散提交的注意力 kernel 合并批处理，单次步骤的 launch 次数从 19,910 压到 2,500。
2. DFlash2 六列共享词表头与干线 GEMM 合批：把投机解码的草稿头与主干矩阵乘合并提交，对应阶段耗时从 83.5 ms 降到 29.5 ms。
3. GDN 提交合批：将原本 8,849 次零散提交合并为 50 次，砍掉大量 CPU 侧驱动发射开销。
4. 高接受率三槽动态草稿行分配：根据三个并发 slot 的实际草稿接受率动态分配 draft 行预算，避免高接受率路被低接受率路拖慢。

{{< mermaid >}}
flowchart LR
    B0["Upstream Baseline (2855160a, 340.26 tok/s)"] --> O1["Multi-Slot QSA Batching (19,910 -> 2,500 launches)"]
    O1 --> O2["DFlash2 6-Col Shared Head + Trunk GEMM Batch (83.5 -> 29.5 ms)"]
    O2 --> O3["GDN Submit Batching (8,849 -> 50)"]
    O3 --> O4["Dynamic Draft Row Allocation (3-Slot)"]
    O4 --> FIN["Production (8e171f0f, 527.04 tok/s, +54.89%)"]
{{< /mermaid >}}

## 上游原版与终版实测对比

同硬件（24GB RTX 4090 D）、同模型（`GSQ-RCO 3.25 bpw + BF16 视觉`）、同 3-slot + DFlash2 配置下，上游原版与终版 `8e171f0f` 的核心指标对比如下：

| 指标 | 上游原版 (`2855160a`) | 优化终版 (`8e171f0f`) | 变化 |
| :--- | :---: | :---: | :---: |
| 3 路并发聚合吞吐 | 340.26 tok/s | 527.04 tok/s | +54.89% |
| 单路代码 decode | 433.62 tok/s | 454.29 tok/s | +4.77% |
| 32K 冷 prefill | 9,493.6 tok/s | 10,584 tok/s | +11.5% |
| BF16 视觉端到端 | 基线 | 提速 21%–31% | - |

单路代码 decode 只涨了不到 5%，和前面 CUPTI 看到的显存带宽墙吻合；真正的变化在三路并发聚合——从“三路不如单路”直接拉到 527 tok/s 档位，32K 冷 prefill 和 BF16 视觉端到端也顺带吃到了合批与发射精简的红利。

## 数值一致性与 batch invariance

大幅改动 GEMM 合批和 kernel 发射路径之后，最容易踩的坑是算错数。我们在验证阶段对 7,747 万个 logits 做了逐位一致核对，确认重构后的计算路径没有引入逻辑偏差。

需要说明的是，多路合批在浮点层面天然存在 batch invariance 差异——不同 batch 大小下，并行归约的加法顺序不同，会在最低有效位产生几个 ULP 的浮点噪声。这属于 IEEE 754 浮点非结合律的正常现象，在贪婪解码或常规采样下不会改变模型本身的分布质量。

---

这套改动目前已经跑在线上 4090 D 上，24GB 显存带着 BF16 视觉还能把三路并发稳在 527 tok/s，对日常多 worker 并行来说，本地算力的利用率基本压到位了。

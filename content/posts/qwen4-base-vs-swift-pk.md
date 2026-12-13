---
title: "同考场盲测 Base 与 Swift Qwen4-35B-A3B，顺便比了 DFlash2 和官方 MTP"
slug: "qwen4-base-vs-swift-pk"
date: "2026-12-13T12:15:00+08:00"
tags: ["qwen4", "swift", "dflash2", "mtp", "strata", "rtx4090d", "bubblewrap"]
description: "在单卡 24GB RTX 4090 D（256K 上下文 + 3-slot）上对 UkisAI Swift Qwen4-35B-A3B 与 Base 进行同考场 5 题 Bubblewrap 盲测与投机解码对比：DFlash2 三路聚合 528.15 tok/s 远超官方内置 MTP（376.27 tok/s），Swift xhigh 档拿到 34/35 且总耗时比 Base 快 35%。"
---

UkisAI 放出了基于 `Qwen4-35B-A3B` 的后训练微调版 `Swift Qwen4-35B-A3B`。核对完模型文件发现一个很省事的细节：它和线上 ISTA `GSQ-RCO IQ3_XXS` 的张量分配完全一致（`diff=0`），可以直接复用已有的 21.76 GB Q8_0 PLE 和 0.90 GB BF16 `mmproj`，只需要多下 15.54 GB 的主片就能在 24GB RTX 4090 D 上跑起来。

不过有两个问题没法靠猜：第一，用 Base 模型训练的 DFlash2 投机解码草稿头，套在微调过的 Swift 上会不会掉接受率，要不要改用官方内置的 MTP？第二，Swift 主打更短的思考链，进真实编码盲测到底会省时间还是会漏边界？

直接拉进同一套 37 文件冻结的 5 题 Bubblewrap 盲测考场，在终版 `8e171f0f` 引擎（256K 上下文、3-slot）上跑了完整对照。

## 投机解码选 DFlash2 还是官方 MTP

本来担心 Base 训练的 DFlash2 碰到后训练模型会因为分布偏移掉接受率，结果实测刚好相反：Swift 的 Thinking 接受率不仅没掉，还略高于 Base。

三组引擎配置在 3-slot 并发下的聚合吞吐直接拉开了差距：

| 配置 | Thinking 接受率 | 3 路并发聚合吞吐 | 相对变化 |
| :--- | :---: | :---: | :---: |
| Base + DFlash2 | 62.22% | 527.04 tok/s | 基线 |
| Swift + DFlash2 | 63.76% | 528.15 tok/s | +0.21% |
| Swift + 官方内置 MTP | - | 376.27 tok/s | -28.8% |

结论很明确：完全没必要为了微调模型换回官方内置 MTP，继续沿用 DFlash2 能保住 528 tok/s 的三路聚合吞吐。

## 五题 Bubblewrap 盲测对照

接着在完全相同的 5 题 Bubblewrap 考场（Python `asyncio` 调度器、TypeScript 配置与事件总线、加权 LRU+TTL、流式 NDJSON、批量汇总 CLI）下，对比了 Base、Swift 默认档和 Swift 官方建议的 `reasoning_effort=xhigh` 档：

| 对比项 | Base (`GSQ-RCO IQ3_XXS`) | Swift（默认档） | Swift（`reasoning_effort=xhigh`） |
| :--- | :---: | :---: | :---: |
| 公开用例通过 | 10/10 | 10/10 | 10/10 |
| 隐藏用例通过 | 35/35 | 32/35 | 34/35 |
| Task 1（asyncio 调度器） | 7/7 | 漏边界 | 7/7 |
| Task 4 8 MiB 探针额外分配 | 8.39 MB | 2,210 B | - |
| 推理 token 总量 | 122,446 | 35,558（-70.96%） | 80,355（-34.4%） |
| 五题总耗时 | 445.7 s | 155.8 s（-65.04%） | 287.7 s（-35.5%） |

{{< mermaid >}}
flowchart LR
    S["Swift Qwen4-35B-A3B"] --> D["Default Effort (155.8 s, -70.96% reasoning tok)"]
    D -->|"Task 1 only 652 tok -> missed edge cases"| R1["32/35 Hidden"]
    S --> X["reasoning_effort=xhigh (287.7 s, -35.5% vs Base)"]
    X -->|"Task 1 recovered 7/7"| R2["34/35 Hidden -> Production Cutover"]
{{< /mermaid >}}

这组数据把 Swift 的脾气照得很清楚：

- 默认档太省 token 了：五题总耗时直接砍掉 65%，而且在 Task 4 的 8 MiB 超长行探针里，它把额外内存分配压到了 KB 级（此前 Base 是 MB 级）。但它在 Task 1 上只思考了 652 tokens 就急着交卷，漏掉并发取消边界，总分掉到 32/35。
- 切到 `reasoning_effort=xhigh` 后平衡点出来了：Task 1 立刻回到 7/7 满分，总分 34/35，同时五题总耗时和推理 token 仍比 Base 少约 35%。

---

跑完这轮盲测，我直接把线上 4090 D 切到了 `Swift + DFlash2`（`8e171f0f` 引擎，配独立 L3 spill 目录，保留 Base 一键回滚链），日常编码默认给 `xhigh` 档。用 1 分隐藏用例的微小差距换来整体 35% 的交付提速，加上 528 tok/s 的三路吞吐，作为本地主力 coding worker 顺手多了。

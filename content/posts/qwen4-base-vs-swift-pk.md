---
title: "同考场盲测 Base 与 Swift Qwen4-35B-A3B，顺便比了 DFlash2 和官方 MTP"
slug: "qwen4-base-vs-swift-pk"
date: "2026-12-13T12:15:00+08:00"
tags: ["qwen4", "swift", "dflash2", "mtp", "strata", "rtx4090d", "bubblewrap"]
description: "在单卡 24GB RTX 4090 D（256K 上下文 + 3-slot）上对 UkisAI Swift Qwen4-35B-A3B 与 Base 进行同考场 5 题 Bubblewrap 盲测与投机解码对比：DFlash2 三路聚合 528.15 tok/s 远超官方内置 MTP（376.27 tok/s），Swift xhigh 档拿到 34/35 且总耗时比 Base 快 35%。"
---

UkisAI 放出了基于 `Qwen4-35B-A3B` 的后训练微调版 `Swift Qwen4-35B-A3B`。核对完模型文件发现一个很省事的细节：它和线上 ISTA `GSQ-RCO IQ3_XXS` 的张量分配完全一致（`diff=0`），可以直接复用已有的 21.76 GB Q8_0 PLE 和 0.90 GB BF16 `mmproj`，只需要多下 15.54 GB 的主片就能在 24GB RTX 4090 D 上跑起来。

不过有两个问题没法靠猜：第一，用 Base 模型训练的 DFlash2 投机解码草稿头，套在微调过的 Swift 上会不会掉接受率，要不要改用官方内置的 MTP？第二，Swift 主打更短的思考链，进真实编码盲测到底会省时间还是会漏边界？

把两个模型放进同一套 37 文件冻结的 5 题 Bubblewrap 盲测，在终版 `8e171f0f` 引擎（256K 上下文、3-slot）上跑了完整对照。

## 投机解码选 DFlash2 还是官方 MTP

本来担心 Base 训练的 DFlash2 碰到后训练模型会因为分布偏移掉接受率，结果实测刚好相反：Swift 的 Thinking 接受率不仅没掉，还略高于 Base。

三组配置在 3-slot 并发下的显存、接受率与聚合吞吐对比如下：

| 配置 | 静默空闲显存 | Thinking 512 接受率 | 3 路并发聚合吞吐 | 相对变化 |
| :--- | :---: | :---: | :---: | :---: |
| Base + DFlash2 | 1,295 MiB | 62.22%（280/450） | 528.06 tok/s | 基线 |
| Swift + DFlash2 | 1,295 MiB | 63.76%（278/436） | 528.15 tok/s | +0.02% |
| Swift + 官方内置 MTP | 2,657 MiB | 72.02%（260/361） | 376.27 tok/s | -28.74% |

官方内置 MTP 确实省出了 1,362 MiB 显存、单路 Thinking 接受率也更高，但 `--spec 3 --batch-mtp` 在三路并发下的整体吞吐比 DFlash2（`--spec 6`）低了近三成。所以没必要为了微调模型换回 MTP，沿用 DFlash2 就能保住 528 tok/s 的三路聚合吞吐。

## 为什么不能只看速度：一道算法题暴露的隐患

在进 5 题盲测前，先拿一道“有符号最短子数组”自然结束题试了水：Base 用了 19,713 个思考 token、50.3 s，用 3,124 个小输入穷举核对全部正确；Swift + DFlash2 只用了 4,530 个思考 token、12.1 s，但在 438 个输入上算错；Swift + MTP 甚至在 2,640 个输入上直接抛 `IndexError`。

速度差了 4 倍，正确率却先崩了。这也是为什么必须拉进 5 题冻结考场，把默认档和官方建议的 `reasoning_effort=xhigh` 档一起验清楚。

## 五题 Bubblewrap 盲测对照

开考前先确认了 `reasoning_effort=xhigh` 确实生效：Strata 的 `qwen4_dialect.py` 把顶层字段渲染进了 system 首行（`Reasoning effort is set to xhigh.`），五题 76 次补全请求全部命中。

同样的 5 题用例下，三组逐题成绩如下：

| 题目 | Base (`GSQ-RCO IQ3_XXS`) | Swift（默认档） | Swift（`xhigh`） |
| :--- | :---: | :---: | :---: |
| 1 · asyncio 调度器 | 7/7 · 108.5 s · 28,897 tok | 5/7 · 19.7 s · 652 tok | 7/7 · 49.4 s · 13,076 tok |
| 2 · TS 配置与事件 | 7/7 · 127.3 s · 38,104 tok | 7/7 · 24.9 s · 2,317 tok | 7/7 · 83.5 s · 26,181 tok |
| 3 · 加权 LRU + TTL | 7/7 · 89.2 s · 25,924 tok | 7/7 · 51.0 s · 18,895 tok | 7/7 · 44.2 s · 13,040 tok |
| 4 · 流式 NDJSON | 7/7 · 54.5 s · 14,453 tok | 7/7 · 23.0 s · 4,096 tok | 7/7 · 53.8 s · 15,255 tok |
| 5 · 批量汇总 CLI | 7/7 · 66.1 s · 15,068 tok | 6/7 · 37.2 s · 9,602 tok | 6/7 · 56.8 s · 12,803 tok |
| **合计（公开均 10/10）** | **35/35 · 445.7 s · 122,446 tok** | **32/35 · 155.8 s · 35,562 tok** | **34/35 · 287.7 s · 80,355 tok** |

{{< mermaid >}}
flowchart LR
    S["Swift Qwen4-35B-A3B"] --> D["Default Effort (155.8 s, -71% reasoning tok)"]
    D -->|"Task 1 only 652 tok -> 5/7"| R1["32/35 Hidden"]
    S --> X["reasoning_effort=xhigh (287.7 s, -35% vs Base)"]
    X -->|"Task 1 recovered 7/7"| R2["34/35 Hidden -> Production Cutover"]
{{< /mermaid >}}

几个关键细节：

- 默认档太省 token 了：五题总耗时砍掉 65%，在 Task 4 的 8 MiB 超长行探针里甚至把额外内存分配压到了 2,210 B（Base 是 8.39 MB）。但它在 Task 1 上只思考了 652 tokens 就急着交卷，漏掉并发取消边界，总分掉到 32/35。
- 切到 `xhigh` 后平衡点出来了：Task 1 思考量涨到 13,076 tokens，立刻回到 7/7 满分，总分 34/35，同时五题总耗时和推理 token 仍比 Base 少约 35%。
- 唯一失分与探针短板：`xhigh` 丢的那 1 分仍在 Task 5 非法 UTF-8 用例（`engine.py` 文本模式迭代提前抛解码异常，报了字节位置 10 但漏报 `line 2`）；另外 `xhigh` 在 Task 4 的 8 MiB 探针里额外峰值反而涨到了 25.17 MB（先追加整个 chunk 再构造切片副本才判超限），说明更长思考链并不自动保证内存边界更优。

---

跑完这轮盲测，我直接把线上 4090 D 切到了 `Swift + DFlash2`（`8e171f0f` 引擎，配独立 L3 spill 目录，保留 Base 一键回滚链），日常编码默认给 `xhigh` 档。用 1 分隐藏用例的微小差距换来整体 35% 的交付提速，加上 528 tok/s 的三路吞吐，作为本地主力 coding worker 顺手多了。

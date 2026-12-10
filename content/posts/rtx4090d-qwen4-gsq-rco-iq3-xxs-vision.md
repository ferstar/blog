---
title: "单卡 4090 D 换用 GSQ-RCO IQ3_XXS 并开启 BF16 视觉"
slug: "rtx4090d-qwen4-gsq-rco-iq3-xxs-vision"
date: "2026-12-11T03:25:00+08:00"
tags: ["rtx4090d", "qwen4", "gsq-rco", "strata", "vision", "quantization", "bubblewrap"]
description: "在 24GB RTX 4090 D 上用同一套 5 题 Bubblewrap 盲测考场实测 GSQ-RCO IQ3_XXS (3.25 bpw) 对比 UD-IQ3_S：隐藏用例 35/35、100% 全专家常驻、省出 4.1 GiB 显存并挂载 BF16 视觉编码器，整卡静默显存 21,385 MiB。"
---

前一篇刚记录完在 24GB RTX 4090 D 上用 Unsloth `UD-IQ3_S` 当本地 coding worker（[前篇实测](/posts/rtx4090d-qwen4-ud-iq3-s-coding-worker/)）。之后看到 GSQ-RCO 作者更新了 `Qwen4-35B-A3B` 的动态量化档位，3.25 bpw 的 `IQ3_XXS` 在静态短题基准上标称 99.6%，比自家 3.50 bpw 的 `IQ3_S`（99.1%）还高 0.5%。

干脆把 `GSQ-RCO IQ3_XXS` 拉进同一套 5 题 Bubblewrap 考场实测一遍。跑完看下来，隐藏用例过了 35/35，显存还比 `UD-IQ3_S` 少占 4.1 GiB，顺手就把 BF16 视觉编码器挂上了。

## 体积口径与三槽吞吐实测

先把文件体积核实清楚：原推提到的 `<12GB`（11.88 GB）对应的是更小的 2.75 bpw `IQ2_S`；3.25 bpw `IQ3_XXS` 的主片是 15.54 GB（GPU 权重 14.03 GB），搭配官方 Q8_0 PLE（21.76 GB，走系统内存不占显存）总计 37.30 GB。

在 24GB 4090 D 三槽并发（`--batch 3`）下，三组实测数据如下：

| 指标 | 原线上 `UD-IQ3_S`（纯文本） | `GSQ-RCO IQ3_XXS`（纯文本 PK） | `GSQ-RCO IQ3_XXS` + BF16 视觉 |
| :--- | :---: | :---: | :---: |
| 24GB 三槽专家常驻 | 10,109 / 10,240（98.7%） | 10,240 / 10,240（100%） | 10,240 / 10,240（100%） |
| 整卡显存（静默 / 峰值） | 22,934 / 24,156 MiB | 19,970 / 20,590 MiB | 21,385 / 21,659 MiB |
| 单路代码吞吐 | 384.67 tok/s | 434.80 tok/s | 433.62 tok/s |
| 3 路聚合吞吐 | 329.56 tok/s | 340.37 tok/s | 340.26 tok/s |
| 32K 冷 Prefill | 9,308.6 tok/s | 9,478.5 tok/s | 9,493.6 tok/s |

纯文本同口径对比下，`GSQ-RCO IQ3_XXS` 把全部专家常驻进了显存，单路代码吞吐比 `UD-IQ3_S` 高 13.0%，3 路聚合高 3.3%。

## 五题 Bubblewrap 同考场盲测

沿用前一篇完全一致的 5 题 Bubblewrap 考场、同一套 SHA-256 冻结用例和 OpenCode 1.19.6 参数，两组结果直接对照：

| 对比项 | `UD-IQ3_S` | `GSQ-RCO IQ3_XXS` |
| :--- | :---: | :---: |
| 公开用例通过 | 10/10 | 10/10 |
| 隐藏用例通过 | 34/35（97.14%） | 35/35（100%） |
| 考后补充探针通过 | 0/3 | 1/3 |
| 工具调用（坏 JSONL / 参数错误） | 95（0 / 0） | 90（0 / 0） |
| 推理 token 总量 | 83,728 | 122,446（+46.2%） |
| 五题总耗时 | 387.9 s | 445.7 s（+14.9%） |

上次 `UD-IQ3_S` 漏报行号的 Task 5 非法 UTF-8 用例这次通过了，90 次工具调用同样没有出现畸形 JSON 或参数错误。代价是推理 token 吐得更多，虽然单路解码快了 13%，五题总耗时还是多花了一截。

## 挂上 BF16 视觉编码器

纯文本下整卡只用到 20 GiB 左右，空出的 4.1 GiB 显存正好用来挂视觉模块：903 MB 的 BF16 `mmproj` 搭配独立编译的 CUDA 13.2 `sm_89` `strata-vision` 编码器，实际显存增量 1,415 MiB。

{{< mermaid >}}
flowchart LR
    REQ["OpenCode / Orca Request (text + image)"] --> API["Strata Server (:8080, --batch 3)"]
    API -->|"Image Input"| VIS["strata-vision (CUDA 13.2 sm_89 + BF16 mmproj, +1,415 MiB)"]
    VIS -->|"Embeddings"| LLM["GSQ-RCO IQ3_XXS (100% Experts Resident)"]
    API -->|"Text Input"| LLM
    LLM <-->|"8-Worker Async"| L3["OpenZL NVMe L3 (32,742 tok reuse)"]
{{< /mermaid >}}

挂完视觉后，整卡静默显存比切换前纯文本 `UD-IQ3_S` 还低 1,549 MiB，文本吞吐几乎没有衰减，3 路并发零互串，OpenZL 跨重启正常复用 32,742 tokens；`/health` 返回 `loaded=true, images=true`，`/v1/models` 声明 `text+image`，重启前后 4 张真实图片验收 4/4 通过。

---

目前线上 4090 D 已经切到 `GSQ-RCO IQ3_XXS` + BF16 视觉，旧 `UD-IQ3_S` 模型和一键回滚脚本保留备用。以后选量化档位，还是少看静态宣传图，直接拉进同考场跑一遍最省事。

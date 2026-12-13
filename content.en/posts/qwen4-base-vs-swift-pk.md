---
title: "Benchmarking Base vs Swift Qwen4-35B-A3B and DFlash2 vs Built-In MTP"
slug: "qwen4-base-vs-swift-pk"
date: "2026-12-13T12:15:00+08:00"
tags: ["qwen4", "swift", "dflash2", "mtp", "strata", "rtx4090d", "bubblewrap"]
description: "Same-sandbox 5-task Bubblewrap benchmark and speculative decoding comparison of UkisAI Swift Qwen4-35B-A3B vs Base on a single 24GB RTX 4090 D: DFlash2 holds 528.15 tok/s 3-slot aggregate vs 376.27 tok/s for built-in MTP, while Swift at reasoning_effort=xhigh scores 34/35 and runs 35% faster than Base."
---

UkisAI released `Swift Qwen4-35B-A3B`, a post-trained fine-tune of `Qwen4-35B-A3B`. Inspecting the GGUF layout revealed a convenient detail: its tensor allocation matches ISTA's `GSQ-RCO IQ3_XXS` (`diff=0`), so it reuses the existing 21.76 GB Q8_0 PLE and 0.90 GB BF16 `mmproj`—requiring only the 15.54 GB main shard to run on a 24GB RTX 4090 D.

Two practical questions needed real numbers: first, does a DFlash2 draft head trained on Base lose acceptance rate on the fine-tuned Swift model, or should I switch to built-in MTP? Second, Swift targets shorter reasoning chains—does that save time in real coding tasks, or does it cut corners on edge cases?

I ran both models through the exact same 37-file frozen 5-task Bubblewrap benchmark on the optimized `8e171f0f` Strata build (256K context, 3-slot).

## Speculative Decoding: DFlash2 vs Built-In MTP

Contrary to the worry that distribution shift would hurt acceptance, Swift's thinking acceptance rate actually ticked up slightly over Base:

| Setup | Idle Free VRAM | Thinking 512 Acceptance | 3-Slot Aggregate | Delta |
| :--- | :---: | :---: | :---: | :---: |
| Base + DFlash2 | 1,295 MiB | 62.22% (280/450) | 528.06 tok/s | Baseline |
| Swift + DFlash2 | 1,295 MiB | 63.76% (278/436) | 528.15 tok/s | +0.02% |
| Swift + Built-In MTP | 2,657 MiB | 72.02% (260/361) | 376.27 tok/s | -28.74% |

Built-in MTP frees 1,362 MiB of VRAM and achieves higher single-stream acceptance, but `--spec 3 --batch-mtp` trails DFlash2 (`--spec 6`) by nearly 29% in 3-slot aggregate throughput. Keeping DFlash2 preserves 528 tok/s across 3 slots.

## Why Speed Alone Isn't Enough

Before the 5-task exam, a natural-termination algorithm probe (shortest subarray with sum ≥ k, negative numbers allowed) showed the risk of short chains: Base spent 19,713 reasoning tokens (50.3 s) and passed all 3,124 exhaustive inputs; Swift + DFlash2 spent 4,530 tokens (12.1 s) but failed 438 inputs; Swift + MTP raised `IndexError` on 2,640 inputs. That made testing both default effort and UkisAI's recommended `reasoning_effort=xhigh` in the frozen 5-task sandbox essential.

## Five-Task Bubblewrap Blind Benchmark

Before running the exam, I verified that `reasoning_effort=xhigh` was actually rendered into the prompt (`Reasoning effort is set to xhigh.` via `qwen4_dialect.py`), confirmed across all 76 completion requests.

Per-task results across the same 5 engineering tasks:

| Task | Base (`GSQ-RCO IQ3_XXS`) | Swift (Default) | Swift (`xhigh`) |
| :--- | :---: | :---: | :---: |
| 1 · `asyncio` scheduler | 7/7 · 108.5 s · 28,897 tok | 5/7 · 19.7 s · 652 tok | 7/7 · 49.4 s · 13,076 tok |
| 2 · TS config & events | 7/7 · 127.3 s · 38,104 tok | 7/7 · 24.9 s · 2,317 tok | 7/7 · 83.5 s · 26,181 tok |
| 3 · weighted LRU + TTL | 7/7 · 89.2 s · 25,924 tok | 7/7 · 51.0 s · 18,895 tok | 7/7 · 44.2 s · 13,040 tok |
| 4 · streaming NDJSON | 7/7 · 54.5 s · 14,453 tok | 7/7 · 23.0 s · 4,096 tok | 7/7 · 53.8 s · 15,255 tok |
| 5 · batch aggregation CLI | 7/7 · 66.1 s · 15,068 tok | 6/7 · 37.2 s · 9,602 tok | 6/7 · 56.8 s · 12,803 tok |
| **Total (all 10/10 public)** | **35/35 · 445.7 s · 122,446 tok** | **32/35 · 155.8 s · 35,562 tok** | **34/35 · 287.7 s · 80,355 tok** |

{{< mermaid >}}
flowchart LR
    S["Swift Qwen4-35B-A3B"] --> D["Default Effort (155.8 s, -71% reasoning tok)"]
    D -->|"Task 1 only 652 tok -> 5/7"| R1["32/35 Hidden"]
    S --> X["reasoning_effort=xhigh (287.7 s, -35% vs Base)"]
    X -->|"Task 1 recovered 7/7"| R2["34/35 Hidden -> Production Cutover"]
{{< /mermaid >}}

Key takeaways:

- Default effort is too terse: it cuts total wall time by 65% and even drops Task 4's 8 MiB probe allocation to 2,210 B (versus 8.39 MB on Base), but spending only 652 reasoning tokens on Task 1 missed async cancellation edge cases, dropping the score to 32/35.
- `reasoning_effort=xhigh` hits the sweet spot: Task 1 recovers to 7/7 (13,076 reasoning tokens), hidden score returns to 34/35, and both wall time and reasoning tokens stay ~35% lower than Base.
- Remaining miss and probe limit: the single miss on `xhigh` is still Task 5's invalid-UTF-8 case (`engine.py` iterates in text mode and raises a decode error with byte offset 10 before line numbering reports `line 2`). On Task 4's 8 MiB probe, `xhigh` peaked at 25.17 MB extra allocation (buffering the full chunk and slicing copies before checking the limit), showing that longer reasoning chains do not automatically guarantee tighter memory bounds.

---

I switched the production 4090 D over to `Swift + DFlash2` (`8e171f0f` engine, dedicated L3 spill directory, keeping Base ready for one-click rollback) with `xhigh` as the default for coding tasks. Trading 1 hidden test point for 35% faster end-to-end delivery at 528 tok/s makes it a noticeably snappier local coding worker.

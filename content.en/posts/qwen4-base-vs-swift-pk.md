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

| Setup | Thinking Acceptance | 3-Slot Aggregate Throughput | Delta |
| :--- | :---: | :---: | :---: |
| Base + DFlash2 | 62.22% | 527.04 tok/s | Baseline |
| Swift + DFlash2 | 63.76% | 528.15 tok/s | +0.21% |
| Swift + Built-In MTP | - | 376.27 tok/s | -28.8% |

There is no reason to fall back to built-in MTP—keeping DFlash2 preserves 528 tok/s across 3 slots.

## Five-Task Bubblewrap Blind Benchmark

Running the same 5 engineering tasks (Python `asyncio` scheduler, TypeScript config + event bus, weighted LRU+TTL, streaming NDJSON, batch aggregation CLI) across Base, Swift default, and Swift at `reasoning_effort=xhigh`:

| Metric | Base (`GSQ-RCO IQ3_XXS`) | Swift (Default) | Swift (`reasoning_effort=xhigh`) |
| :--- | :---: | :---: | :---: |
| Public Tests | 10/10 | 10/10 | 10/10 |
| Hidden Tests | 35/35 | 32/35 | 34/35 |
| Task 1 (`asyncio` scheduler) | 7/7 | Missed edge cases | 7/7 |
| Task 4 8 MiB Probe Extra Alloc | 8.39 MB | 2,210 B | - |
| Total Reasoning Tokens | 122,446 | 35,558 (-70.96%) | 80,355 (-34.4%) |
| Total Wall Time | 445.7 s | 155.8 s (-65.04%) | 287.7 s (-35.5%) |

{{< mermaid >}}
flowchart LR
    S["Swift Qwen4-35B-A3B"] --> D["Default Effort (155.8 s, -70.96% reasoning tok)"]
    D -->|"Task 1 only 652 tok -> missed edge cases"| R1["32/35 Hidden"]
    S --> X["reasoning_effort=xhigh (287.7 s, -35.5% vs Base)"]
    X -->|"Task 1 recovered 7/7"| R2["34/35 Hidden -> Production Cutover"]
{{< /mermaid >}}

The trade-off is clear:

- Default effort is too terse: it slashes total wall time by 65% and even cuts Task 4's 8 MiB probe allocation down to kilobytes (versus megabytes on Base), but it only spent 652 reasoning tokens on Task 1 and missed async cancellation edge cases, dropping to 32/35.
- Switching to `reasoning_effort=xhigh` hits the sweet spot: Task 1 recovers to 7/7, total hidden score returns to 34/35, and both wall time and reasoning tokens stay ~35% lower than Base.

---

I switched the production 4090 D over to `Swift + DFlash2` (`8e171f0f` engine, dedicated L3 spill directory, keeping Base ready for one-click rollback) with `xhigh` as the default for coding tasks. Trading 1 hidden test point for 35% faster end-to-end delivery at 528 tok/s makes it a noticeably snappier local coding worker.

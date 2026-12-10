---
title: "Switching to GSQ-RCO IQ3_XXS With BF16 Vision on a Single RTX 4090 D"
slug: "rtx4090d-qwen4-gsq-rco-iq3-xxs-vision"
date: "2026-12-11T03:25:00+08:00"
tags: ["rtx4090d", "qwen4", "gsq-rco", "strata", "vision", "quantization", "bubblewrap"]
description: "Same-sandbox 5-task Bubblewrap benchmark of GSQ-RCO IQ3_XXS (3.25 bpw) vs UD-IQ3_S on a single 24GB RTX 4090 D: 35/35 hidden tests, 100% resident experts, 4.1 GiB VRAM headroom used to enable BF16 vision at 21,385 MiB idle VRAM."
---

In my [previous post](/en/posts/rtx4090d-qwen4-ud-iq3-s-coding-worker/), I settled on Unsloth `UD-IQ3_S` for a local coding worker on a 24GB RTX 4090 D. Shortly after, GSQ-RCO's author released updated `Qwen4-35B-A3B` dynamic quants listing 99.6% static retention at 3.25 bpw (`IQ3_XXS`), 0.5% higher than their own 3.50 bpw `IQ3_S` (99.1%).

I ran `GSQ-RCO IQ3_XXS` through the same 5-task Bubblewrap benchmark to check. It passed 35/35 hidden tests and used 4.1 GiB less VRAM than `UD-IQ3_S`, which left enough room to attach the BF16 vision encoder.

## Size Breakdown and 3-Slot Throughput

First, the file size numbers: the `<12GB` (11.88 GB) figure in the announcement corresponds to 2.75 bpw `IQ2_S`. The 3.25 bpw `IQ3_XXS` main shard is 15.54 GB (14.03 GB GPU weights), paired with the official Q8_0 PLE (21.76 GB in system RAM, zero VRAM) for 37.30 GB total.

Under 3-slot concurrency (`--batch 3`) on the 24GB RTX 4090 D:

| Metric | Old `UD-IQ3_S` (Text) | `GSQ-RCO IQ3_XXS` (Text PK) | `GSQ-RCO IQ3_XXS` + BF16 Vision |
| :--- | :---: | :---: | :---: |
| 24GB 3-Slot Resident Experts | 10,109 / 10,240 (98.7%) | 10,240 / 10,240 (100%) | 10,240 / 10,240 (100%) |
| Total VRAM (Idle / Peak) | 22,934 / 24,156 MiB | 19,970 / 20,590 MiB | 21,385 / 21,659 MiB |
| Single-Stream Code | 384.67 tok/s | 434.80 tok/s | 433.62 tok/s |
| 3-Slot Aggregate | 329.56 tok/s | 340.37 tok/s | 340.26 tok/s |
| 32K Cold Prefill | 9,308.6 tok/s | 9,478.5 tok/s | 9,493.6 tok/s |

In text-only mode, `GSQ-RCO IQ3_XXS` keeps 100% of experts resident, pushing single-stream code speed up 13.0% and 3-slot aggregate throughput up 3.3%.

## Same-Sandbox 5-Task Bubblewrap Benchmark

Using the exact same 5-task Bubblewrap sandbox, SHA-256 frozen tests, and OpenCode 1.19.6 flags from the previous run:

| Metric | `UD-IQ3_S` | `GSQ-RCO IQ3_XXS` |
| :--- | :---: | :---: |
| Public Tests | 10/10 | 10/10 |
| Hidden Tests | 34/35 (97.14%) | 35/35 (100%) |
| Post-Exam Probes | 0/3 | 1/3 |
| Tool Calls (Bad JSONL / Arg Errors) | 95 (0 / 0) | 90 (0 / 0) |
| Total Reasoning Tokens | 83,728 | 122,446 (+46.2%) |
| Total Wall Time | 387.9 s | 445.7 s (+14.9%) |

It passed the Task 5 invalid-UTF-8 line-number test that `UD-IQ3_S` missed, with 0 malformed JSONL lines and 0 argument errors across 90 tool calls. The trade-off is longer reasoning chains, which extended total wall time even with faster token generation.

## Enabling the BF16 Vision Encoder

With text-only usage around 20 GiB, the spare 4.1 GiB of VRAM comfortably fits the 903 MB BF16 `mmproj` and a standalone CUDA 13.2 `sm_89` `strata-vision` encoder (+1,415 MiB VRAM).

{{< mermaid >}}
flowchart LR
    REQ["OpenCode / Orca Request (text + image)"] --> API["Strata Server (:8080, --batch 3)"]
    API -->|"Image Input"| VIS["strata-vision (CUDA 13.2 sm_89 + BF16 mmproj, +1,415 MiB)"]
    VIS -->|"Embeddings"| LLM["GSQ-RCO IQ3_XXS (100% Experts Resident)"]
    API -->|"Text Input"| LLM
    LLM <-->|"8-Worker Async"| L3["OpenZL NVMe L3 (32,742 tok reuse)"]
{{< /mermaid >}}

With vision enabled, idle VRAM is still 1,549 MiB lower than the old text-only `UD-IQ3_S`. Text throughput barely moved, 3-slot concurrency had zero cross-talk, OpenZL reused 32,742 tokens across restarts, `/health` reports `loaded=true, images=true`, `/v1/models` advertises `text+image`, and 4/4 real image checks passed before and after restart.

---

The 4090 D is now running `GSQ-RCO IQ3_XXS` + BF16 vision in production, with the old `UD-IQ3_S` files and rollback script kept on hand. Running the same sandbox benchmark beats guessing from static retention charts.

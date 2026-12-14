---
title: "Switching to BF16 PLE on RTX 4090 D and Benchmarking pi vs OpenCode"
slug: "rtx4090d-bf16-ple-pi-vs-opencode"
date: "2026-12-14T08:50:00+08:00"
tags: ["rtx4090d", "qwen4", "swift", "bf16", "pi", "opencode", "strata", "bubblewrap"]
description: "Replacing Q8_0 PLE with 40.96 GB BF16 PLE in system RAM on a 24GB RTX 4090 D (zero extra VRAM, 468.16 tok/s single-stream, 531.76 tok/s 3-slot), followed by a same-sandbox 5-task Bubblewrap comparison of pi 1.10.0 vs OpenCode 1.19.6."
---

After switching the production 24GB RTX 4090 D to `Swift Qwen4-35B-A3B`, I ran two follow-up checks: replacing the Q8_0 PLE weights (21.76 GB) in system RAM with the official BF16 PLE (40.96 GB), and comparing `pi` against `OpenCode` as the local coding worker client in the same 37-file frozen 5-task Bubblewrap sandbox.

This note sticks strictly to the measured numbers and sample limits.

## Replacing Q8_0 PLE With BF16 PLE

In Strata, Qwen4-35B-A3B's Per-Layer Embedding (PLE) runs via `--ple-io ram` and uses zero VRAM. As long as host RAM has headroom, swapping 21.76 GB Q8_0 PLE for 40.96 GB BF16 PLE costs no GPU memory:

- Memory & startup: RAM load took 0.4 s, steady-state VmRSS sits at 65.55 GiB, with zero additional VRAM used on the 4090 D.
- Throughput: on the same `8e171f0f` engine, single-stream code decode moved from 454.29 to 468.16 tok/s, and 3-slot aggregate moved from 527.04 to 531.76 tok/s.

It is a modest gain, but with spare host RAM already available, keeping full-precision PLE is an easy win.

## Benchmarking pi and OpenCode in the Same Sandbox

With BF16 PLE live, I ran three single-pass 5-task blind exams against the exact same server (`Swift + BF16 PLE + DFlash2`), frozen 37-file sandbox, and task prompts:

- pi default: sends native `medium`, mapped by Strata's Qwen4 dialect to `high`.
- OpenCode default: omits reasoning effort, rendered by Strata as `high`.
- OpenCode `xhigh`: explicitly sets `reasoning_effort=xhigh`.

{{< mermaid >}}
flowchart LR
    BW["Bubblewrap Sandbox (37 Frozen Files)"] --> C1["pi 1.10.0 Default (mapped to high)"]
    BW --> C2["OpenCode 1.19.6 Default (rendered high)"]
    BW --> C3["OpenCode 1.19.6 xhigh"]
    C1 --> SRV["Strata 8e171f0f (Swift + BF16 PLE + DFlash2)"]
    C2 --> SRV
    C3 --> SRV
{{< /mermaid >}}

Summary comparison:

| Metric | `pi 1.10.0` Default | `OpenCode 1.19.6` Default | `OpenCode 1.19.6` `xhigh` |
| :--- | :---: | :---: | :---: |
| Public / Hidden Tests | 10/10 · 34/35 | 10/10 · 33/35 | 10/10 · 34/35 |
| Post-Exam Probes | 1/3 | 1/3 | 1/3 |
| Task 2 `tsc --noEmit` | Pass | Pass | Pass |
| Task 4 8 MiB Probe Peak | 8.39 MB | 2,232 B | 16.78 MB |
| Total Wall Time | 163.25 s | 216.66 s | 318.27 s |
| Total Reasoning Tokens | 34,221 | 60,771 | 90,877 |
| Non-Reasoning Output Tokens | 22,847 | 21,071 | 22,605 |
| HTTP 200 / Tool Calls / Tool Errors | 60/60 · 70 · 0 | 75/75 · 80 · 0 | 65/65 · 78 · 0 |

All three runs had zero malformed tool calls or argument errors. The main difference was client overhead and reasoning length: at the same effective `high` tier, `pi`'s lighter system prompt and tool loop cut total wall time by 24.65% and reasoning tokens by 43.69% compared to OpenCode default—and nearly halved wall time (-48.71%) with 62.34% fewer reasoning tokens compared to OpenCode `xhigh`.

## Misses, Probes, and Sample Boundaries

Looking closely at the misses keeps the result in perspective:

- Common miss: all three runs missed the same Task 5 invalid-UTF-8 test (decoding the whole file before line numbering, reporting byte offset 10 without `line 2`). OpenCode default also missed one hidden case in Task 1 (6/7), while `pi` and OpenCode `xhigh` both scored 7/7 on Task 1.
- Post-exam probes: all three scored 1/3 (passing Task 2's null-prototype array check, failing Task 1's overlapping cancel check). Task 4's 8 MiB line-limit memory peak swung widely—OpenCode default stayed in the kilobyte range while `pi` and OpenCode `xhigh` landed in the megabyte range (see table above).
- Sample boundary: each column is a single pass over 5 small engineering tasks. A 1-point difference (33/35 vs 34/35) and single-run variance in how Task 4's buffer gets written fall within normal sampling noise and should not be extrapolated into a universal ranking.

---

Practically speaking, BF16 PLE is free in VRAM and slightly faster, so it stays in production. `pi` reached a comparable pass rate with fewer requests and fewer reasoning tokens, making it a faster daily driver for dispatching local Qwen4 workers.

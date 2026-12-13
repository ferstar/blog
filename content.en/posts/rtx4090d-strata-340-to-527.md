---
title: "Pushing 3-Slot Strata Throughput From 340 to 527 tok/s on a Single RTX 4090 D"
slug: "rtx4090d-strata-340-to-527"
date: "2026-12-13T12:10:00+08:00"
tags: ["rtx4090d", "strata", "cuda", "qwen4", "dflash2", "cupti", "inference"]
description: "Optimizing Strata on a single 24GB RTX 4090 D (GSQ-RCO 3.25 bpw + BF16 vision, 256K context, 3-slot + DFlash2) via multi-slot QSA batching, DFlash2 shared head + trunk GEMM batching, GDN submit batching, and dynamic draft row allocation—lifting 3-slot aggregate throughput from 340.26 to 527.04 tok/s (+54.89%)."
---

In my previous setup on a 24GB RTX 4090 D (`GSQ-RCO 3.25 bpw` + BF16 vision), 3-slot aggregate throughput sat around 340 tok/s. Power telemetry showed an interesting split: during 131K prefill, board power stayed pinned at 420–423.6 W (right against the 425 W cap), while decode dropped to 345–370 W.

CUPTI profiling explained why: single-stream `Q6_K` weight reads were already pulling 915 GB/s—90.8% of the 4090 D's 1,008 GB/s theoretical GDDR6X bandwidth. Single-stream decode was already memory-bound; the real headroom was in multi-slot scheduling overhead and batching efficiency.

Starting from upstream (`2855160a`), I ran several rounds of engine optimizations under the exact same model, 256K context, and 3-slot + DFlash2 config, pushing the production build (`8e171f0f`) past 527 tok/s aggregate. All changes are published as 4 clean commits at [ferstar/Strata (`feat/ad102-4090d-opt`)](https://github.com/ferstar/Strata/tree/feat/ad102-4090d-opt).

## Why Decode Sits at 370 W and Multi-Slot Batching Matters

Decode is memory-bound: with 90% of VRAM bandwidth saturated by single-stream weight reads, compute units spend most of their time waiting on memory, leaving power below the 425 W wall.

Yet 3-slot concurrency (`--batch 3`) was actually slower in aggregate than single-stream decode, meaning slots weren't reusing compute and were instead paying heavy kernel-launch and small-GEMM fragmentation overhead.

Four changes addressed this:

1. Multi-slot QSA batching: merged per-slot attention launches into batched kernels, cutting launches per step from 19,910 down to 2,500.
2. DFlash2 6-column shared vocab head + trunk GEMM batching: fused speculative draft head and trunk GEMM submissions, dropping that stage from 83.5 ms to 29.5 ms.
3. GDN submit batching: consolidated 8,849 individual submissions into 50, eliminating CPU-side driver launch overhead.
4. Dynamic draft row allocation: allocated draft row budgets across the 3 slots based on live acceptance rates so high-acceptance streams aren't stalled by low-acceptance ones.

{{< mermaid >}}
flowchart LR
    B0["Upstream Baseline (2855160a, 340.26 tok/s)"] --> O1["Multi-Slot QSA Batching (19,910 -> 2,500 launches)"]
    O1 --> O2["DFlash2 6-Col Shared Head + Trunk GEMM Batch (83.5 -> 29.5 ms)"]
    O2 --> O3["GDN Submit Batching (8,849 -> 50)"]
    O3 --> O4["Dynamic Draft Row Allocation (3-Slot)"]
    O4 --> FIN["Production (8e171f0f, 527.04 tok/s, +54.89%)"]
{{< /mermaid >}}

## Upstream vs Production Benchmark

Same 24GB RTX 4090 D, same `GSQ-RCO 3.25 bpw + BF16 vision` model, same 3-slot + DFlash2 config:

| Metric | Upstream (`2855160a`) | Optimized (`8e171f0f`) | Delta |
| :--- | :---: | :---: | :---: |
| 3-Slot Aggregate Throughput | 340.26 tok/s | 527.04 tok/s | +54.89% |
| Single-Stream Code Decode | 433.62 tok/s | 454.29 tok/s | +4.77% |
| 32K Cold Prefill | 9,493.6 tok/s | 10,584 tok/s | +11.5% |
| BF16 Vision End-to-End | Baseline | 21%–31% faster | - |

Single-stream code decode moved by under 5%, matching the bandwidth wall seen in CUPTI. The real gain landed in 3-slot aggregate throughput—jumping past 527 tok/s—with 32K cold prefill and BF16 vision end-to-end latency also benefiting from reduced launch overhead.

## Numerical Verification and Batch Invariance

Heavy GEMM batching and launch-path refactors can easily introduce silent math bugs. We verified 77.47 million logits bitwise against the baseline to confirm no logical regressions.

Batching does naturally introduce minor batch-invariance differences: changing batch sizes alters parallel reduction order, producing a few ULPs of floating-point noise in the least significant bits. That is normal IEEE 754 non-associativity and does not degrade greedy or sampled output quality.

---

The optimized build is now live on the 4090 D, holding 527 tok/s across 3 slots with 256K context and BF16 vision in 24GB of VRAM—getting full mileage out of a single consumer card for parallel local workers.

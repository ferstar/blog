---
title: "Pushing 3-Slot Strata Throughput From 340 to 527 tok/s on a Single RTX 4090 D"
slug: "rtx4090d-strata-340-to-527"
date: "2026-12-13T12:10:00+08:00"
tags: ["rtx4090d", "strata", "cuda", "qwen4", "dflash2", "cupti", "inference"]
description: "Optimizing Strata on a single 24GB RTX 4090 D (GSQ-RCO 3.25 bpw + BF16 vision, 256K context, 3-slot + DFlash2) from CUPTI bandwidth profiling through kernel batching, a dedicated prefill slab, and guarded dynamic draft-row scheduling—lifting 3-slot aggregate throughput from 340.26 to 527.04 tok/s (+54.89%)."
---

In my previous setup on a 24GB RTX 4090 D (`GSQ-RCO 3.25 bpw` + BF16 vision), 3-slot aggregate throughput sat around 340 tok/s. Power telemetry showed a clear split: during 131K prefill, board power stayed pinned at 420–423.6 W (right against the 425 W cap), while decode dropped to 345–370 W.

CUPTI profiling explained why: single-stream `Q6_K` weight reads were already pulling 915 GB/s—90.8% of the 4090 D's 1,008 GB/s theoretical GDDR6X bandwidth. Single-stream decode was already memory-bound; the real headroom was in multi-slot scheduling overhead and batching efficiency.

Starting from upstream (`2855160a`), I ran five rounds of engine optimizations under the exact same model, 256K context, and 3-slot + DFlash2 config, pushing the production build (`8e171f0f`) past 527 tok/s aggregate. All changes are published as 4 commits at [ferstar/Strata (`feat/ad102-4090d-opt`)](https://github.com/ferstar/Strata/tree/feat/ad102-4090d-opt).

## Round 1: Separating the Bandwidth Wall From Kernel & Slab Overhead

Decode is memory-bound: with 90% of VRAM bandwidth saturated by single-stream weight reads, compute units wait on memory and power stays below 425 W. Yet 3-slot concurrency (`--batch 3`) was actually slower in aggregate than single-stream decode, pointing directly to launch overhead and small-GEMM fragmentation.

Round 1 (`0d93a0b1`) tackled the low-level kernels and prefill workspace first:

- Enabled AD102-specific B6 MMVQ verification kernels (`STRATA_AD102_OPT=1`) tuned for 114 SMs, 384-bit bus, and 72 MiB L2 (`Q6_K` 5/6 columns; `Q5_K`/`Q4_K`/`IQ4_XS` 6 columns) while preserving exact reduction order.
- Allocated a dedicated 1,498 MiB fused-prefill workspace (`STRATA_AD102_RESIDENT_SLAB=1`) instead of borrowing 1,933 expert cache slots (2.13 GiB).
- Enabled async next-layer streaming KV prefetch (`STRATA_KV_PREFETCH=1`) and capped the 3-slot DFlash2 verifier CUDA Graph LRU at 6.

That round alone lifted 3-slot aggregate from 340.26 to 396.07 tok/s (+16.40%) and 32K cold prefill from 9,493.6 to 10,526.5 tok/s (+10.88%).

## Mid-Stage Batching: Cutting 20K Launches Down to 2.5K

The next rounds focused on eliminating CPU-side launch overhead and fragmented submissions:

1. Multi-slot QSA batching: merged per-slot attention launches into batched kernels, cutting launches per step from 19,910 down to 2,500.
2. DFlash2 6-column shared vocab head + trunk GEMM batching: fused speculative draft head and trunk GEMM submissions, dropping that stage from 83.5 ms to 29.5 ms.
3. GDN submit batching: consolidated 8,849 individual submissions into 50.

By this point, 3-slot aggregate had reached 463–477 tok/s—just tens of milliseconds shy of 500 tok/s.

## Breaking 500 tok/s: Tail Imbalance and Rejected Patches

Breaking down the per-event timeline of a 3×160 concurrent run exposed a tail imbalance: the 8 draft rows were statically split `3/3/2` by slot index, leaving slot 2 permanently short by one row. Slots 0 and 1 finished at 861 ms and 886 ms, while slot 2 had 44 tokens left and had to `BSTOP` back to single-slot `GEN`, costing another 130 ms.

Two aggressive patches were tested and rejected along the way:

- `rejected.patch` reused the initial `GEN` prefill, pushing throughput to 532–543 tok/s, but diverged at token 28 in staggered Chinese free-text because the reuse path differed numerically from full re-prefill.
- `balance.patch` unconditionally rebalanced draft rows by remaining token budget (~508 tok/s), but diverged at token 123 in staggered Chinese free-text.

The final `guard.patch` (`8e171f0f`) only adjusts row budgets when all 3 slots have attempted at least 12 drafts with ≥90% acceptance rate. All three slots finished nearly simultaneously (932.87 / 933.07 / 933.33 ms), eliminating the tail switchback and pushing 3-slot aggregate past 527 tok/s.

{{< mermaid >}}
flowchart LR
    B0["Upstream (2855160a, 340.26 tok/s)"] --> R1["R1: AD102 MMVQ + 1,498 MiB Slab (396.07 tok/s)"]
    R1 --> R2["R2-R4: QSA / DFlash2 GEMM / GDN Batching (~470 tok/s)"]
    R2 --> R5["R5: Guarded 3-Slot Dynamic Draft Rows (527.04 tok/s)"]
{{< /mermaid >}}

## Upstream vs Production Benchmark

Same 24GB RTX 4090 D, same `GSQ-RCO 3.25 bpw + BF16 vision` model, same 3-slot + DFlash2 config:

| Metric | Upstream (`2855160a`) | Optimized (`8e171f0f`) | Delta |
| :--- | :---: | :---: | :---: |
| 3-Slot Aggregate Throughput | 340.26 tok/s | 527.04 tok/s | +54.89% |
| Single-Stream Code Decode | 433.62 tok/s | 454.29 tok/s | +4.77% |
| 32K Cold Prefill | 9,493.6 tok/s | 10,584 tok/s | +11.5% |
| Calibration Card Vision (TTFT / Total) | 205.91 / 256.41 ms | 158.43 / 206.69 ms | -23.1% / -19.4% |
| Parcel Label Vision (TTFT / Total) | 201.56 / 252.46 ms | 134.16 / 182.35 ms | -33.4% / -27.8% |

Single-stream code decode moved by under 5%, matching the bandwidth wall seen in CUPTI. The real gains landed in 3-slot aggregate throughput, 32K cold prefill, and BF16 vision end-to-end latency.

## Numerical Verification and Batch Invariance

Heavy GEMM batching and launch-path refactors can easily introduce silent math bugs. I verified 77.47 million logits bitwise against the baseline to confirm no logical regressions.

Batching does naturally introduce minor batch-invariance differences: changing batch sizes alters parallel reduction order, producing a few ULPs of floating-point noise in the least significant bits. That is normal IEEE 754 non-associativity and does not degrade greedy or sampled output quality.

---

The optimized build is now live on the 4090 D, holding 527 tok/s across 3 slots with 256K context and BF16 vision in 24GB of VRAM—getting full mileage out of a single consumer card for parallel local workers.

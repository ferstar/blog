---
title: "Benchmarking Hibana Against Basalt on DGX Spark"
slug: "dgx-spark-hibana-vs-basalt"
date: "2026-12-06T20:25:00+08:00"
tags: ["dgx-spark", "gb10", "hibana", "basalt", "qwen4", "benchmark"]
description: "Benchmarking sharar-project/hibana against Basalt on DGX Spark (GB10) using the same RadixArk Qwen4-35B-A3B NVFP4 and DFlash2 weights. Hibana only led on 1.3K-token TTFT, while trailing Basalt in single-stream decode, memory footprint, and cold-start stability—so production stays on Basalt."
---

> I am not a native English speaker; this article was translated by AI.

Right after moving my DGX Spark (GB10) from Strata to Basalt NVFP4 for Qwen4-35B-A3B, I came across `sharar-project/hibana` (formerly Sharar), a new inference engine built specifically for GB10. Its homepage makes a bold pitch: "Tailored to the model. Tuned to the machine. Built for agents."—complete with a paper, blog post, FlashInfer, Triton, CuTe, hand-written CUDA, and SSD prefix caching.

Since I already had the RadixArk Qwen4-35B-A3B NVFP4 and DFlash2 weights on disk, I reused them zero-copy and ran Hibana head-to-head against Basalt on the same Spark box.

## Cold-Start and Slot-Warmup Rough Edges

Before any benchmarking even started, startup hit a wall. The first launch took 91 seconds just to load weights, followed by JIT compilation across two FlashInfer kernel sets and the draft vocabulary CUDA extension. At 330 seconds it was still not ready and timed out under our downtime cap.

After caching the compiled artifacts and retrying, we hit a reproducible bug: starting Qwen4/DFlash2 with 2 slots held three requests simultaneously during warmup and threw `draft request capacity exceeded`. Falling back to the default 4 slots got it running, but even with cached JIT artifacts, weight loading still took 79 seconds and HTTP readiness took 97.14 seconds. By comparison, Basalt goes from start to model loaded in 41 seconds, with weight loading logged at around 5 seconds.

## Head-to-Head Against Basalt on the Same Weights

Both engines ran on the same GB10 using the same RadixArk Qwen4-35B-A3B NVFP4 (`7d83fac3`) and DFlash2 (`cb9d9b21`) weights, 262,144 max context, identical prompts, temperature 0, and thinking disabled. Basalt used its local bundle and production 2-slot config; Hibana used its native shard loader, `fast` profile, default 4 slots with SSD disabled, and up to 2 client streams (128 output tokens single-stream, 256 per stream for 2-way concurrency):

| Benchmark | Basalt | Hibana |
| :--- | :---: | :---: |
| ~50 tokens (TTFT / decode) | 267 ms / 98.8 tok/s | 385 ms / 74.0 tok/s |
| ~1.3K tokens (median of 3, TTFT / decode) | 494 ms / 99.5 tok/s | 225 ms / 92.1 tok/s |
| ~1.3K tokens (effective prefill, input / TTFT) | 2,693 tok/s | 5,961 tok/s |
| ~8.3K tokens (first uncached, TTFT / decode) | 2.06 s / 87.6 tok/s | 8.51 s / 84.5 tok/s |
| ~8.3K tokens (effective prefill, input / TTFT) | 4,044 tok/s | 981 tok/s |
| 2-way ~1.3K aggregate output (median of 2) | 110.4 tok/s | 113.0 tok/s |
| GPU process memory | 31.2 GiB steady | 40.6 GiB ready, 42.4 GiB peak |

Hibana's one clear bright spot is medium-prompt prefill: after a 1.53 s first run at 1.3K tokens, the next two runs brought median TTFT down to less than half of Basalt's, with effective prefill more than double Basalt's. Re-sending the exact same 8.3K request also hit the in-process prefix cache (8,320 / 8,343 tokens), dropping TTFT to 562 ms.

Everywhere else, it fell behind. Short 50-token requests were slower in both TTFT and decode; single-stream decode at 1.3K and 8.3K was slightly slower; 2-way aggregate throughput was essentially tied. The 8.51 s uncached 8.3K TTFT was dragged down by on-the-fly cubin compilation for the sparse NVFP4 kernel.

The memory gap was even wider. At readiness, PyTorch had already allocated 39.88 GiB—20.53 GiB for weights, 2.66 GiB for KV pages, and roughly 14.3 GiB for the recurrent state pool alone—peaking more than 11 GiB above Basalt's steady-state footprint.

Once the runs finished, I shut Hibana down and switched straight back to Basalt. The landing page reads great, but on the same GB10 with the same weights, Basalt holds up far better today.

## Links

- Hibana repo: [sharar-project/hibana](https://github.com/sharar-project/hibana)
- Basalt repo: [Maxrio9/Qwen4-Basalt-NVFP4](https://github.com/Maxrio9/Qwen4-Basalt-NVFP4)

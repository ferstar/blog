---
title: "Tinkering with Strata on DGX Spark: From MTP and DFlash2 to Benchmarking Inkling"
slug: "dgx-spark-strata-inference"
date: "2026-12-06T18:25:00+08:00"
tags: ["dgx-spark", "gb10", "strata", "llm", "benchmark"]
description: "Tinkering with the Strata inference engine on DGX Spark (GB10), covering MTP vs DFlash2 cutovers, upgrading from 0.1.57 to 0.1.67, and head-to-head speed and 5-task benchmarks between Qwen 3.8 Flash Next and Inkling 2 Mini before switching back to Qwen."
---

> I am not a native English speaker; this article was translated by AI.

DGX Spark (GB10, aarch64) comes with 128 GB of unified memory, which looks roomy on paper for local inference. Once you actually start tinkering with Strata on it, though, published numbers and real-world feel often diverge.

Over the past few weeks I ran several rounds of experiments on this Spark box: testing DFlash2 against MTP, upgrading the engine version, and—tempted by the official 74.3 tok/s figure—pulling down Inkling 2 Mini for a head-to-head run against Qwen 3.8 Flash Next.

## First Rollback from MTP to DFlash2

In early November, Spark was running Strata 0.1.57 with `Qwen 3.8 Flash Next` (`IQ3_S`, 256K context) and external MTP (`--spec 4 --spec-min-p 0.5`). Upgrading the engine only swapped the binary while keeping the old launcher and config, so `--draft dflash2` did not turn on automatically.

Switching to DFlash2 manually for a 3-prompt short Chinese comparison, both arms finished cleanly, but median end-to-end speed dropped from 43.3 tok/s on MTP to 34.0 tok/s on DFlash2—about 21.6% slower. A small sample does not cover every workload, yet a 20%+ regression on short prompts was a non-starter for production, so I rolled right back to MTP.

## Upgrading to Strata 0.1.67 and the `thinking token` Quirk

By late November, I upgraded Spark's Strata from 0.1.57 to 0.1.67 (Control to 0.1.68). The first cutover triggered a rollback; a second cutover stabilized the service, passing live inference and structured tool-calling checks. By this point, Qwen 3.8 Flash Next with DFlash2 was holding above 50 tok/s on Spark.

Along the way I hit an API quirk: with a 240-token cap on short replies, the Strata/Qwen pipeline counts thinking tokens together with visible output against `max_tokens`. Hitting the cap returned `finish_reason=length` and left only a 20-character half-sentence.

## Benchmarking Inkling 2 Mini

Strata's published GB10 number for Inkling 2 Mini was 74.3 tok/s, noticeably faster than what Qwen was getting on this Spark. I pulled down Inkling 2 Mini (`SQ-20` with `DSpark`) to test it—19.98 GB for text and vision weights, or about 20.55 GB with the tokenizer and GB10 engine.

### Text-Only Speed Test

Both models ran at 256K context with the same benchmark script and English prompts, caching and thinking disabled, temperature 0, generating 256 tokens each. Short and long inputs ran 2 rounds each (Qwen reused its earlier DFlash2 run from the same day; Inkling used DSpark, not interleaved):

| Input Size | Model (drafter) | Input Tokens | Mean TTFT | Total Time | API Decode |
| :--- | :--- | :---: | :---: | :---: | :---: |
| Short (55 lines) | Qwen (DFlash2) | 1,496–1,497 | 1.18 s | 5.95 s | 53.5 tok/s |
| Short (55 lines) | Inkling (DSpark) | 1,329–1,330 | 0.69 s | 6.66 s | 42.8 tok/s |
| Long (840 lines) | Qwen (DFlash2) | 21,908–21,909 | 9.76 s | 14.85 s | 50.1 tok/s |
| Long (840 lines) | Inkling (DSpark) | 19,381–19,382 | 12.69 s | 20.77 s | 31.6 tok/s |

Inkling had a faster TTFT on short inputs, but trailed Qwen in both total latency and decode speed. At ~20K input tokens the gap widened further, with non-overlapping total-time ranges across both rounds.

### Five Head-to-Head Tasks

Beyond raw speed, I ran 5 identical tasks the same day: 3 practical agent tasks and 2 vision tasks using 900×500 screenshots directly against Strata, timed end-to-end. To avoid interrupting the live Inkling service (256K + DSpark), Qwen ran as a 32K + DFlash2 sidecar instance for this stage:

| Task | Qwen | Inkling | Result |
| :--- | :---: | :---: | :--- |
| Incident brief (<180 chars) | 74.88 s | 15.07 s | Both covered key facts; Qwen also specified 18 min from detection |
| CSV reconciliation | 31.45 s | 32.08 s | Both passed download verification and caught all 3 anomalies |
| Canary rollout decision | 46.85 s | 10.84 s | Qwen gave a clear rollout call; Inkling stopped for approval after a shell permission denial |
| Monitoring screenshot (vision) | 1.85 s | 16.28 s | Both got all 4 metrics and the delta right |
| Order screenshot (vision) | 3.39 s | 18.51 s | Both found the earliest blocked order and time delta |

Looking at text and vision latency together, Inkling was only faster on the incident brief. On both vision tasks, Qwen finished in a fraction of Inkling's time, and on the canary decision Qwen produced a grounded recommendation directly. Of course, resource constraints, quantization formats, drafters, and sample size limit what this says about the base models in general—it only settles which deployment fits this box.

That same day I switched Spark back to Qwen 3.8 Flash Next, keeping 256K context and vision. Running real workloads on your own hardware always beats reading official benchmark numbers.

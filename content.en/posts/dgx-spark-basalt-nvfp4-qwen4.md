---
title: "Swapping DGX Spark's Inference Engine: Moving Qwen4-35B-A3B from Strata to Basalt NVFP4"
slug: "dgx-spark-basalt-nvfp4-qwen4"
date: "2026-12-06T18:40:00+08:00"
tags: ["dgx-spark", "gb10", "basalt", "nvfp4", "qwen4", "dflash2"]
description: "Running Qwen4-35B-A3B UD-Q4_K_M via Strata on DGX Spark (GB10) hovered at 75–90 tok/s. Building Maxrio9/Qwen4-Basalt-NVFP4 from source with NVFP4 + DFlash2 pushed 512-token code benchmarks to 168.19 tok/s, and production 256K context runs hit 107.29 tok/s on Chinese and 228.63 tok/s on code."
---

> I am not a native English speaker; this article was translated by AI.

When Qwen4-35B-A3B came out, I first ran `UD-Q4_K_M` via Strata on DGX Spark (GB10), getting 75 to 90 tok/s single-stream. Since GB10 is Blackwell with native NVFP4 support, sticking to conventional quantization felt like leaving hardware capability on the table.

After spotting `Maxrio9/Qwen4-Basalt-NVFP4`, I built it from source directly on Spark, ran a 39-run serial benchmark using a file-verified local RadixArk NVFP4 conversion, and cut production over from Strata to Basalt.

## 39-Run Serial Benchmark

With GB10 dedicated to the benchmark, I compared three Basalt modes (no speculation, native MTP, DFlash2) against Strata `UD-Q4_K_M` on the same machine and spot-checked output quality. Weights came from a locally converted RadixArk NVFP4 package (some weight shards in the official pre-packed bundle differed from the local conversion):

| Mode | Decode Speed | Peak VRAM | vs Strata (`UD-Q4_K_M`) |
| :--- | :---: | :---: | :--- |
| Basalt + DFlash2 (512-tok code) | 168.19 tok/s | 21,022 MiB | +87.7% vs same-prompt Strata (89.61 tok/s) |
| Basalt + DFlash2 (~8K context) | 103.06 tok/s | 21,022 MiB | All 3 runs exceeded 100 tok/s |
| Basalt + Native MTP | 122.09 tok/s (peak) | 20,730 MiB | ~4.5 GiB less VRAM than Strata |
| Basalt (no-spec baseline) | ~72 tok/s | 19,981 MiB | - |

Even without speculative decoding, Basalt's raw NVFP4 speed already approached Strata's quantized range. Turning on native MTP pushed past 120 tok/s while saving a substantial chunk of VRAM; with DFlash2, short code neared 170 tok/s, and ~8K context stayed in triple digits.

## Smooth Cutover to `basalt.service`

With the numbers holding up, I moved it to production. On Spark I disabled `strata.service` (keeping the original unit and weights intact for instant rollback) and enabled a systemd-managed `basalt.service` listening on `0.0.0.0:8080`, configured for 262,144 (256K) context, DFlash2 (`spec=8`), and model alias `Qwen4-35B-A3B`.

Handover from stopping the old service to the new model being ready took about 43 seconds, with boot autostart verified and zero restarts. At 256K context, NVML GPU process memory usage on unified memory held between 26,262 and 26,346 MiB. Live production runs measured 107.29 tok/s on Chinese reviews and 228.63 tok/s on code samples.

Moving from Strata to Basalt finally put GB10's Blackwell hardware to proper use.

## Links

- Inference engine: [Maxrio9/Qwen4-Basalt-NVFP4](https://github.com/Maxrio9/Qwen4-Basalt-NVFP4)
- Drafter weights: [RadixArk/Qwen4-35B-A3B-Dflash2](https://huggingface.co/RadixArk/Qwen4-35B-A3B-Dflash2)

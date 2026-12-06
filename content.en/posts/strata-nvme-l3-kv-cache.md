---
title: "Building an NVMe L3 KV Cache for Strata on a Single RTX 4090 D"
slug: "strata-nvme-l3-kv-cache"
date: "2026-12-07T06:55:00+08:00"
tags: ["cuda", "io_uring", "nvme", "kv-cache", "strata", "qwen4"]
description: "Inspired by MiniMax-AI/MFlashKV, I built a consumer-grade NVMe L3 KV Cache for Strata on a single RTX 4090 D using Linux io_uring and a fixed 16 MiB pinned staging slab (PR #8512). Near-256K cold-restart restore dropped to 2 s, 1M context dropped from 5.4 min to 7.95 s, and production holds 389.74 tok/s at 3-way concurrency."
---

> I am not a native English speaker; this article was translated by AI.

When MiniMax open-sourced `MiniMax-AI/MFlashKV`—their GPU-direct NVMe KV Cache engine—I immediately dug into the code hoping to bring it to Strata on my single RTX 4090 D. Three hard requirements shut down any consumer single-GPU setup right away: a Hopper (`SM90+`) GPU, DOCA 3.4 GPUNetIO with a RoCEv2 ConnectX RDMA NIC, and unbinding the native driver to dedicate an offline raw NVMe drive.

Still, I genuinely needed disk-backed KV Cache—surviving service restarts without cold prefill and keeping dozens of long sessions warm. Instead of porting `MFlashKV` code, I borrowed its core idea—fixed-size chunks with a two-stage async pipeline—and built a single-box version on top of Strata using Linux `io_uring` and a fixed 16 MiB pinned staging slab. That landed in PR `#8512` and is now running in production.

## A Two-Phase Design Without Raw Disks or RDMA

The implementation spanned two phases, adding 1,701 net lines of code.

### Persistent Prefix Index and Warm/Cold Tiers

Phase 1 focused on durable persistence. Using a recursive SHA-256 prefix index with final token-by-token and image-key verification, shared root prefixes across sessions are materialized into immutable V1 files so different sessions sharing a system prompt can reuse them directly.

Every persisted snapshot carries a full deployment manifest SHA-256 check (covering model weights, PLE, quantization, RoPE, tokenizer, chat template, and vision files) and commits atomically via `fsync + rename` to avoid partial reads. We also added idle-time background flushing, time-bounded QUIT drain, and direct cold-tier writes under low RAM, backed by 16 RAM parking slots and a 128 GiB NVMe quota with LRU eviction.

### `io_uring` Async Chunked Restore

Phase 2 (`STRATA_SESSION_READ=async`) adapted `MFlashKV`'s fixed-chunk pipeline idea, breaking synchronous full-snapshot reads into 4 MiB Linux `io_uring` async chunks (falling back smoothly to worker `pread` or synchronous reads on non-Linux or unsupported kernels).

We pre-allocate four aligned 4 MiB pinned staging slabs (16 MiB total). While `io_uring` reads the next chunk from NVMe, the current chunk runs CRC verification, populates the host pool, and issues `cudaMemcpyAsync` (GDN, PLE, indexer, and resident pages H2D) in parallel. State is published atomically only after all chunks pass verification.

{{< mermaid >}}
flowchart LR
    NVMe["NVMe V1 Snapshot (4 MiB chunks)"] -->|"io_uring async read"| Slab["4x4 MiB Pinned Staging Slab"]
    Slab -->|"overlap with next chunk"| CRC["CRC Verify"]
    CRC --> Host["Host Pool Fill"]
    CRC --> H2D["cudaMemcpyAsync H2D (GDN / PLE / Indexer / Resident)"]
    Host --> Publish["Atomic State Publish"]
    H2D --> Publish
{{< /mermaid >}}

## 120 Cold-Disk Benchmarks and a 1M Context Smoke Test

The test box is a single RTX 4090 D (24 GB VRAM), 125 GB RAM, and a KIOXIA EXCERIA PLUS G3 NVMe (4 MiB `O_DIRECT` sequential read 3,272 MiB/s, write 3,329 MiB/s), running `Qwen4-35B-A3B` (`UD-IQ3_XXS`) with `DFlash2 Q8_0`. Across 32K, 128K, and near-256K contexts, we ran 20 cold-disk A/B iterations per tier (120 samples total), recomputing only 5 uncached tokens, with 100% token-for-token parity across the first 64 output tokens against cold prefill:

| Context Length | Cold Prefill | RAM Restore | Sync SSD (P50 / P95) | `io_uring` (P50 / P95) | Speedup vs Cold |
| :--- | :---: | :---: | :---: | :---: | :---: |
| 32K (32,704 tok) | 4,761 ms | 53.7 ms | 491.5 / 519.3 ms | 313.8 / 325.8 ms | 15.2× |
| 128K (131,008 tok) | 19,727 ms | 89.7 ms | 1,496.7 / 1,519.7 ms | 967.8 / 1,077.6 ms | 20.4× |
| Near-256K (262,048 tok) | 44,419 ms | 137.7 ms | 3,045.6 / 3,068.7 ms | 2,011.0 / 2,044.4 ms | 22.1× |

Compared to synchronous full-snapshot reads, `io_uring` cut P95 restore latency by another 29% to 37%. At near-256K, peak RSS also dropped from 41.72 GiB to 38.63 GiB.

We also ran a 1M context smoke test (~1M prompt tokens, 12.9 GB V1 snapshot): cold prefill TTFT took 321.92 s (5.4 minutes), cross-restart sync SSD brought it down to 13.65 s, and `io_uring` pushed it to 7.95 s (40.5× faster, peak RSS cut from 79.95 GiB to 70.09 GiB, again recomputing only 5 tokens). One boundary worth noting upfront: at 1M, sync and async SSD outputs matched each other identically, but diverged from 1M cold prefill starting at token 19 (32K, 128K, and 256K all matched token-for-token), which is documented in the PR.

## Production Results

Port 8080 on this 4090 D now runs 3-way concurrency + `DFlash2 Q8_0` + 128 GiB persistent NVMe L3 + `STRATA_SESSION_READ=async`. All 10,240 experts stay resident in VRAM, and 3-way SSE aggregate throughput holds at 389.74 tok/s with zero cross-session bleed.

Testing a 34,065-token prompt across a service restart reused 34,060 tokens directly: `io_uring` read + CRC + H2D took 495.9 ms total, cutting TTFT from 4.04 s down to 0.55 s. Day to day, it comfortably serves 6 to 10 staggered coding agents while keeping dozens of long sessions intact across restarts.

No Hopper, no RDMA, no raw disks—disk-backed KV Cache on a single RTX 4090 D, bringing data-center tricks down to everyday hardware.

## Links

- Upstream PR: [Niko1221/Strata#8512](https://github.com/Niko1221/Strata/pull/8512)
- Inspiration: [MiniMax-AI/MFlashKV](https://github.com/MiniMax-AI/MFlashKV)

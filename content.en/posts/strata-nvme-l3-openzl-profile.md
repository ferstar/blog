---
title: "Compressing Strata NVMe L3 KV Cache with a Static OpenZL Profile"
slug: "strata-nvme-l3-openzl-profile"
date: "2026-12-07T08:30:00+08:00"
tags: ["openzl", "zstd", "io_uring", "nvme", "kv-cache", "strata"]
description: "Built a 9.2 KB static 256-channel OpenZL KV compression profile for Strata NVMe L3 on an RTX 4090 D with an 8-worker io_uring pipeline. Nearly doubled Zstd 1's disk savings while cutting near-256K restore TTFT P50 by 24.4% and P95 by 6.8%, with 100% greedy token parity across 63 runs."
---

> I am not a native English speaker; this article was translated by AI.

Once the NVMe L3 KV Cache was up and running, disk usage was the next thing on my mind: a 1M-context V1 snapshot takes 12.9 GB, so could we compress it? Trying general-purpose `Zstd 1` first gave a sobering result. Over half of a real long-context snapshot is INT8 K/V with ~7.5 bit/B entropy; black-box compression saved only 6.24% to 6.52%, while 4-worker P95 tail latency on long contexts actually regressed by 11.6% to 15.8%.

General compressors cannot see tensor structure and end up burning CPU for almost nothing. Rather than forking `OpenZL`, I used it as a framework: define a versioned schema for Strata and build a dedicated static compression profile for inference KV snapshots.

## A 9.2 KB Static 256-Channel Profile

Offline benchmarks on a real 637.63 MiB 34K V1 snapshot compared four approaches:

| Approach | Disk Saved | Decode Throughput | Notes |
| :--- | :---: | :---: | :--- |
| General `Zstd 1` | 11.80% | 1,797 MiB/s (1 core) | Black-box general compressor |
| Basic `OpenZL typed` | 15.85% | 1,017 MiB/s (1 core) | Basic type awareness |
| `OpenZL` 256-channel static graph | 24.50% | 5,043 MiB/s (4 cores) | 9,248 B serialized profile, zero external schema |
| `OpenZL` capacity Selector | 30.83% | 5,279 MiB/s (8 cores) | Capacity-oriented tier |

One counterintuitive finding: running the OpenZL Trainer only squeezed out an extra 0.217% over the static graph while slowing down decompression. Going straight with the static 256-channel graph gave a 9.2 KB serialized profile with zero external schema dependency on the decode side, byte-exact verification, and 4-core decode throughput well above our NVMe's 3,272 MiB/s sequential read speed.

{{< mermaid >}}
flowchart LR
    V1["NVMe Compressed V1 Snapshot"] -->|"io_uring 4 MiB chunks"| Workers["8-Worker OpenZL Static 256-ch Decode"]
    Workers -->|"9.2 KB built-in profile"| Slab["Pinned Staging Slab + CRC"]
    Slab --> H2D["cudaMemcpyAsync H2D + Host Pool"]
    H2D --> Ready["Atomic State Publish"]
{{< /mermaid >}}

## 8-Worker End-to-End Benchmarks

Plugging the static profile into the `io_uring` async restore pipeline on RTX 4090 D + i9-14900KF, we ran 63 cold-disk end-to-end benchmarks (backward-compatible with mixed uncompressed V1 snapshots, 63/63 matching the first 64 greedy tokens 100%):

| Context Length | Disk Saved | 8-Worker TTFT P50 (vs uncompressed `io_uring`) | 8-Worker TTFT P95 (vs uncompressed `io_uring`) |
| :--- | :---: | :---: | :---: |
| 32K | 11.76% | -13.9% | -6.0% |
| 128K | 11.52% | -19.4% | +3.3% |
| Near-256K | 11.38% | -24.4% | -6.8% |

Compared to `Zstd 1`'s ~6% savings, the static profile nearly doubled disk savings. More importantly, moving to 8 workers tamed decompression jitter: at the largest context tier, both P50 and P95 dropped below uncompressed `io_uring`, eliminating the 4-worker tail-latency regression.

This static profile + 8-worker setup is now live, and Draft PR `#8529` is up upstream on top of `#8512`. Black-box compressors stall on high-entropy KV; expose the data layout to the compression framework, and you can win on both space and speed.

## Links

- OpenZL compression PR: [Niko1221/Strata#8529](https://github.com/Niko1221/Strata/pull/8529)
- Prerequisite PR (NVMe L3 KV Cache): [Niko1221/Strata#8512](https://github.com/Niko1221/Strata/pull/8512)
- OpenZL: [facebook/openzl](https://github.com/facebook/openzl)

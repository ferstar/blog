---
title: "Running Qwen4 UD-IQ3_S on a Single RTX 4090 D as a Zero-Cost Coding Worker"
slug: "rtx4090d-qwen4-ud-iq3-s-coding-worker"
date: "2026-12-10T14:55:00+08:00"
tags: ["rtx4090d", "qwen4", "strata", "orca", "opencode", "bubblewrap", "quantization", "vibe-coding"]
description: "Comparing GSQ-RCO-IQ3_S, UD-IQ4_XS, and UD-IQ3_S on a single 24GB RTX 4090 D, then wiring UD-IQ3_S into Orca as a zero-cost coding worker: 351 GiB disk cleanup in 2 minutes, atomic engine self-upgrade in 10 minutes, and 34/35 (97.14%) hidden tests in a 5-task Bubblewrap blind benchmark with zero malformed tool calls."
---

In my previous post on multi-bot parallelism and N-to-1 exploration, I mentioned that the workflow burns tokens quickly. Offloading routine coding, ops scripts, and standard verification to a local GPU takes a huge bite out of the API bill.

I wired `Qwen4-35B-A3B` on a single 24GB RTX 4090 D into Orca (via OpenCode 1.19.6) as a zero-cost coding worker. After testing three quantization tiers to find the sweet spot, I had Qwen clean its own host disk and hot-upgrade its own inference engine, then ran it through a 5-task Bubblewrap blind benchmark where it scored 34/35 (97.14%) on hidden tests. Here are the exact numbers, sandbox setup, and edge-case limits so you can replicate the setup directly.

## Choosing Between Unsloth UD and `GSQ-RCO-IQ3_S`

I started with `GSQ-RCO-IQ3_S` in production. It kept all MoE experts resident in VRAM and posted ~90% on static short-task benchmarks like HumanEval, but people kept reporting that Unsloth's `UD-IQ4_XS` performed better on real coding tasks.

Testing `UD-IQ4_XS` hit a wall immediately. Under 3-slot concurrency (`--batch 3`) on Strata (`2855160a`), the 24GB 4090 D couldn't hold every expert—roughly 15% spilled out of VRAM, dragging throughput down. Even dropping to a single slot barely improved speed while giving up concurrency.

Digging into the ISTA-DASLab discussions and Unsloth's 35.1B-token long-context agentic evaluations cleared things up: `GSQ-RCO` excels at preserving scores on static short benchmarks, whereas Unsloth UD consistently holds up better (roughly 10%–20% ahead) in complex engineering generation and long-context agentic loops. Looking one notch down led to `UD-IQ3_S`—lower KLD than `UD-IQ3_XXS` (0.081), coding quality on par with `UD-IQ4_XS`, and a footprint right in the 24GB 3-slot sweet spot.

Here is how the three tiers compared on the same 24GB RTX 4090 D:

| Quantization | Size | 24GB 3-Slot Resident Experts | Single-Stream Code | 3-Slot Aggregate | Notes |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `GSQ-RCO-IQ3_S` (3.50 bpw) | - | 100% resident | - | - | ~90% HumanEval, less stable in long-context agentic generation |
| `UD-IQ4_XS` | ~20.4 GB | 8,738 / 10,240 (85.3%) | 356.43 tok/s | 285.99 tok/s | ~15% expert spill; single-slot still only 380.98 tok/s |
| **`UD-IQ3_S`** | **~18.3 GB** | **10,109 / 10,240 (98.7%)** | **382.86 tok/s** | **333.45 tok/s** | KLD 0.074, 32K cold prefill 9,329.0 tok/s |

With `UD-IQ3_S`, 3-slot single-stream speed beat `UD-IQ4_XS` in single-slot mode, 3-slot aggregate throughput jumped 16.6%, and cross-restart OpenZL 8-worker recovery took only 366.8–430 ms. I deleted `UD-IQ4_XS`, dropped the 53 GiB `GSQ-RCO-IQ3_S` directory, and locked in `UD-IQ3_S`.

## Two Self-Ops Tasks Right After Wiring Into Orca

Before running synthetic benchmarks, I gave the local `UD-IQ3_S` worker two real ops tasks via OpenCode 1.19.6—at zero API cost.

### Cleaning Its Own Host Disk

Root disk usage on the test machine had climbed to 89%. Within 2 minutes, Qwen audited 340,000 lines of `lsof` output, avoided every live service dependency, and safely removed 36 cache entries plus 8 obsolete L3 spill directories—freeing 351 GiB (`89% -> 58%`) without disturbing the live service on port 8080.

### Hot-Upgrading Its Own Inference Engine

Next, I asked Qwen—running on Strata—to upgrade Strata itself. In 10 minutes it compiled a CUDA 13.2 `sm_89` Release binary (`2855160a`) from source, wrote a single atomic switchover script to swap the service without dropping its own session, and verified 3-slot SSE streaming plus cross-restart OpenZL L3 recovery.

{{< mermaid >}}
flowchart LR
    B["Source Build (CUDA 13.2 sm_89)"] --> S["Atomic Switch Script"]
    S --> STOP["Stop Old Strata"]
    STOP --> START["Start New Strata (2855160a)"]
    START --> HC{"Wait /health == 200"}
    HC -->|"Pass"| QA["3-Slot SSE + OpenZL L3 QA"]
    HC -->|"Fail"| RB["Auto Rollback to Old"]
{{< /mermaid >}}

## Five-Task Bubblewrap Blind Benchmark

Ops scripts are one thing; multi-file engineering logic is another. I had Codex author 5 engineering tasks and ran Qwen blind inside a locked-down Bubblewrap sandbox:

- Session isolation: one fresh OpenCode 1.19.6 session per task, stdin bound to `/dev/null`, 300s timeout (10s max forced cleanup), `--auto --format json --thinking --pure`.
- Filesystem & network isolation: Bubblewrap mounted only the task workspace, OpenCode, and read-only toolchains (Python 3.14.2, pytest 8.4.2, Bun 1.4.5, TypeScript 5.9.3). No access to hidden tests, reference solutions, other task folders, or host credentials. Network access went strictly through a local relay with auth handled outside the sandbox.
- Frozen grading: all source files, tests, and reference implementations were SHA-256 hashed before the run. Baseline code passed 10/10 public and 0/35 hidden tests; reference solutions passed 10/10 public and 35/35 hidden. Grading copied submissions to a clean directory, restored original public tests and type contracts, and ran hidden tests offline.

The 5 tasks covered a Python `asyncio` scheduler (backoff, cancellation, shutdown), TypeScript multi-file config merge + event bus, weighted LRU+TTL with clock rollback, streaming NDJSON parser with split UTF-8 chunks, and a multi-file batch aggregation CLI:

| Task | Public | Hidden | Wall Time | Turns | Tool Calls | Bad JSONL / Arg Errors | Reasoning Share |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 · asyncio scheduler | 2/2 | 7/7 | 87.66 s | 14 | 15 | 0 / 0 | 68.24% |
| 2 · TS config & events | 2/2 | 7/7 | 101.33 s | 25 | 34 | 0 / 0 | 76.07% |
| 3 · weighted LRU + TTL | 2/2 | 7/7 | 55.56 s | 8 | 10 | 0 / 0 | 78.53% |
| 4 · streaming NDJSON | 2/2 | 7/7 | 69.15 s | 17 | 17 | 0 / 0 | 78.47% |
| 5 · batch aggregation CLI | 2/2 | 6/7 | 74.16 s | 16 | 19 | 0 / 0 | 74.57% |
| **Total** | **10/10** | **34/35** | **387.86 s** | **80** | **95** | **0 / 0** | **74.83%** |

Beyond the 34/35 score, the operational reliability stood out:

- Zero malformed tool calls: across 111,887 total output tokens (83,728 reasoning), 85 HTTP requests returned 200 (100%), and all 95 tool calls produced 0 malformed JSON lines and 0 argument validation errors across 80 turns.
- Proactive self-testing: averaging 77.6s per task, Task 2 passed strict `tsc --noEmit` with exit code 0, and Qwen wrote 16, 22, 33, 45, and 31 regression tests of its own across the five tasks—even catching and fixing its own directory-order assumption in Task 5.
- The single formal miss: on Task 5, invalid UTF-8 correctly exited with code 1 and preserved the existing output file, but `engine.py` opened the file in text mode. `TextIOWrapper` raised the UTF-8 decode error before reaching the line-numbered JSON loop, so the top-level handler in `cli.py` printed the byte offset without `line 2`.

### Three Edge-Case Limits Exposed by Post-Exam Probes

After grading, three targeted probes against the reference solutions mapped out the real ceiling of this local quant:

1. Task 1 double-cancel interrupting async cleanup: canceling `run()` into an awaited `finally` block and then calling `close()` caused `_cancel_active()` to call `task.cancel()` a second time on an already-canceling task, interrupting async cleanup.
2. Task 2 null-prototype array check: `Object.setPrototypeOf([1, 2], null)` is still an array, but the candidate's root patch check only inspected the prototype without excluding arrays.
3. Task 4 oversized-line memory bound: feeding an 8 MiB single record with a 64 B line cap returned the right error event and recovered, but buffered the slice into a `bytearray` before checking length—peaking at 16.78 MB extra in `tracemalloc` versus 2.16 KB for the reference implementation.

## Local Configuration

On the GPU host, Strata runs on the 24GB RTX 4090 D with 3-slot concurrency, INT8 KV cache, DFlash2 speculative decoding, and 8-worker async OpenZL L3 recovery (paths and key sanitized):

```json
{
  "exe": "/path/to/strata-runtimes/engine/strata",
  "args": [
    "--pack", "/path/to/Qwen4-35B-A3B-UD-IQ3_S/strata-pack",
    "--native", "/path/to/Qwen4-35B-A3B-UD-IQ3_S-trunk40.gguf",
    "--native-dense-gguf", "/path/to/Qwen4-35B-A3B-UD-IQ3_S-trunk40.gguf",
    "--ple-gguf", "/path/to/UD-IQ3_S/Qwen4-35B-A3B-UD-IQ3_S-00002-of-00002.gguf",
    "--expert-profile", "/path/to/expert-profile.bin",
    "--expert-cache", "auto",
    "--prefill", "4096",
    "--max-context", "262144",
    "--kv", "int8",
    "--kv-resident", "65536",
    "--vram-reserve-mib", "1024",
    "--draft", "dflash2",
    "--draft-model", "/path/to/qwen4-dflash2.q8_0.pack",
    "--draft-fallback", "none",
    "--draft-tap", "block-input",
    "--spec", "6",
    "--draft-conf", "0.35",
    "--draft-cap", "6",
    "--conversation-spill-dir", "/path/to/conversation-spill",
    "--conversation-spill-persist",
    "--conversation-spill-mib", "131072",
    "--conversation-cache-mib", "32000",
    "--conversation-cache-slots", "16",
    "--batch", "3"
  ],
  "model_name": "qwen4-35b-a3b",
  "port": 8080,
  "host": "0.0.0.0",
  "api_key": "<YOUR_API_KEY>",
  "parallel": 3,
  "env": {
    "STRATA_PF_FUSED": "1",
    "STRATA_NO_ARENA_THP": "1",
    "STRATA_DF2_HEAD": "native",
    "STRATA_DF2_ATTN_MODE": "causal",
    "STRATA_SESSION_READ": "async",
    "STRATA_SESSION_COMPRESS": "openzl",
    "STRATA_SESSION_DECOMPRESS_WORKERS": "8",
    "STRATA_SESSION_READ_QD": "8"
  }
}
```

On the workstation, add an `openai-compatible` provider in `~/.config/opencode/opencode.json` with `tool_call` and `reasoning` enabled so Orca / OpenCode can route directly to it:

```json
{
  "provider": {
    "strata-local": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Strata Local",
      "options": {
        "baseURL": "http://<GPU_HOST>:8080/v1",
        "apiKey": "<YOUR_API_KEY>"
      },
      "models": {
        "qwen4-35b-a3b": {
          "name": "Qwen4 35B A3B (Strata Local)",
          "limit": {
            "context": 262144,
            "output": 16384
          },
          "tool_call": true,
          "reasoning": true
        }
      }
    }
  }
}
```

## 2026-12-11 Update: Switching to GSQ-RCO `IQ3_XXS` With BF16 Vision

After publishing this post, GSQ-RCO's author released updated `Qwen4-35B-A3B` dynamic quants listing 99.6% static retention at 3.25 bpw (`IQ3_XXS`). I ran it through the same 5-task Bubblewrap benchmark and switched over:

- Size breakdown: the `<12GB` (11.88 GB) figure corresponds to 2.75 bpw `IQ2_S`. The 3.25 bpw `IQ3_XXS` main shard is 15.54 GB (14.03 GB GPU weights), paired with the official Q8_0 PLE (21.76 GB in system RAM, zero VRAM) for 37.30 GB total.
- Same-sandbox 5-task benchmark: `GSQ-RCO IQ3_XXS` passed 10/10 public and 35/35 hidden tests (including the Task 5 invalid-UTF-8 line-number case), passed 1/3 post-exam probes (vs 0/3), and logged 90 tool calls with 0 malformed JSONL and 0 argument errors. The trade-off was 46.2% more reasoning tokens (122,446 vs 83,728) and 445.7 s total wall time (+14.9%).
- VRAM & vision: text-only PK used 4.1 GiB less VRAM than `UD-IQ3_S`, leaving room for the 903 MB BF16 `mmproj` and a standalone CUDA 13.2 `sm_89` `strata-vision` encoder (+1,415 MiB). Idle VRAM sits at 21,385 MiB (21,659 MiB peak)—1,549 MiB lower than the old text-only `UD-IQ3_S` (22,934 MiB)—with 100% of experts resident and 4/4 real image checks passing across restarts.

| Metric | Old `UD-IQ3_S` (Text) | `GSQ-RCO IQ3_XXS` (Text PK) | `GSQ-RCO IQ3_XXS` + BF16 Vision |
| :--- | :---: | :---: | :---: |
| 24GB 3-Slot Resident Experts | 10,109 / 10,240 (98.7%) | 10,240 / 10,240 (100%) | 10,240 / 10,240 (100%) |
| Total VRAM (Idle / Peak) | 22,934 / 24,156 MiB | 19,970 / 20,590 MiB | 21,385 / 21,659 MiB |
| Single-Stream Code | 384.67 tok/s | 434.80 tok/s | 433.62 tok/s |
| 3-Slot Aggregate | 329.56 tok/s | 340.37 tok/s | 340.26 tok/s |
| 32K Cold Prefill | 9,308.6 tok/s | 9,478.5 tok/s | 9,493.6 tok/s |

{{< mermaid >}}
flowchart LR
    REQ["OpenCode / Orca Request (text + image)"] --> API["Strata Server (:8080, --batch 3)"]
    API -->|"Image Input"| VIS["strata-vision (CUDA 13.2 sm_89 + BF16 mmproj, +1,415 MiB)"]
    VIS -->|"Embeddings"| LLM["GSQ-RCO IQ3_XXS (100% Experts Resident)"]
    API -->|"Text Input"| LLM
    LLM <-->|"8-Worker Async"| L3["OpenZL NVMe L3 (32,742 tok reuse)"]
{{< /mermaid >}}

The production 4090 D is now running `GSQ-RCO IQ3_XXS` + BF16 vision with 32,742-token cross-restart OpenZL L3 reuse and `/health` reporting `loaded=true, images=true`.

## What to Route Here, and What to Keep on Cloud Models

After these runs, my routing boundary for the 4090 D is straightforward:

- Route to local `UD-IQ3_S`: ops scripts, scheduled cleanups, medium-complexity multi-file feature work, regression tests, and routine bug fixes. At 333 tok/s aggregate across 3 slots, ~80s per task, and zero tool-call errors, it handles daily work smoothly at zero API cost.
- Keep on frontier cloud models: overlapping async cancellation races, strict streaming memory bounds, and major architectural overhauls.

Getting this level of speed, stability, and zero tool-call errors out of a single 24GB consumer card is more than enough to absorb ~70% of everyday engineering chores.

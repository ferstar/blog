---
title: "Rewriting Agent web_fetch With a 40 KB Static GBDT in Pure Go"
slug: "go-40kb-static-gbdt-web-fetch"
date: "2026-12-24T23:05:00+08:00"
tags: ["golang", "gbdt", "web-fetch", "html", "markdown", "ai-agent"]
description: "From benchmarking WebXtract to exposing substring class-name bugs on a 48-page unseen suite, and finally compiling a 40.9 KiB static GBDT with Go-first 34-dim DOM features directly into a Go binary—7.13 ms P95 on 84 unseen pages and 36.8 MiB peak RSS."
---

I tested the open-source `webxtract` (`webxtract@0.0.6`) for agent web fetching: English docs preserved code blocks and tables nicely, but on V2EX it returned little more than a row of arrows—while the Node process peaked at 338 MiB of RSS.

Its core idea was still appealing: compile a lightweight decision tree directly into the app and serialize surviving DOM blocks straight to Markdown. On a 15-page bilingual benchmark (7 Chinese, 8 English), WebXtract dropped to 62% Chinese recall in text mode and 80% in Markdown mode, truncated long Python docs, and misfired on product/pricing pages, whereas Go used only 32–40 MiB on the same 15 pages. Since embedding Node inside a pure Go backend wasn't an option, I rebuilt the pipeline in Go.

## The Substring Blacklist Trap Exposed by 48 Unseen Pages

First, I added Markdown preservation (code fences, tables, headings) and block denoising in pure Go. On the original 15 pages, numbers jumped to 98.5% Chinese recall, 95.8% English recall, 97.1% overall, 56/58 code blocks, 34/38 tables, and 85/87 headings.

Those numbers looked suspiciously overfit. I collected a brand-new 48-page frozen test suite (24 Chinese, 24 English—covering news/gov sites, tech forums, long-form research, API docs, pricing pages, short pages, and 6 login/captcha/paywall pages) with strict zero domain overlap against the original 15 pages, stored offline with SHA-256 checksums.

Running on those 48 pages exposed the reality immediately: overall recall fell to 84.9%, code fidelity dropped to 26.1%, tables collapsed to 9.4%, and HTTP 200 login/paywall gating hit 0/4.

Inspecting the 8 worst failures revealed a simple bug—substring class-name blacklists were pruning entire ancestor layout wrappers around the main content:

- Tencent Cloud API docs: `rno-toc-layout` matched `toc`, wiping out 76 parameter tables.
- Django docs: `sidebar-right` matched `sidebar`, dropping 214 code blocks and 106 headings.
- Docker CLI docs: `with-sidebar` matched `sidebar`, dropping 93 code blocks, 9 tables, and 53 headings.
- Vue Chinese docs: `has-sidebar` matched `sidebar`, dropping 36 code blocks and 18 headings.
- `kernel.org` short contact page: body text lived inside `aside#featured` and got stripped by a blanket `<aside>` rule.

Adding ancestor layout protection and deterministic HTTP 200 login/QR/paywall checks (referred to below as the Pure-Go Rules build) brought 48-page recall back to 100% and restored code/table fidelity.

## Compiling a 40.9 KiB Static GBDT Into Go

Even after fixing the blacklist, the code still relied on hardcoded class lists and magic thresholds (`<20 words`, `30/150 words`, `3 links`, `2x density`). Tuning heuristics per site doesn't scale.

I replaced block filtering with a DOM block-level GBDT exported as static Go weights with zero external runtime dependencies.

The key design decision was **Go-first unified feature extraction**: both training data generation and production inference execute the exact same Go `golang.org/x/net/html` code to compute 34 generic DOM structural features—char/word counts, CJK/punctuation/digit ratios, link density, DOM depth, sibling count, semantic ancestors (`<main>`, `<article>`, `<nav>`, `<aside>`, `<footer>`, `<header>`), code/table/heading/form signals, relative position, and neighbor block lengths. Zero domain features, zero class-name features, zero site-specific rules. Max probability diff between Python and Go inference measured `8.44e-15`, eliminating train/serve skew at the source.

{{< mermaid >}}
flowchart LR
    HTML["Raw HTML"] --> DOM["Single x/net/html DOM"]
    DOM --> FE["Go 34-Dim Generic DOM Features"]
    FE --> GBDT["40.9 KiB Static Go GBDT (48 Trees, Depth 4)"]
    DOM --> GATE["Deterministic HTTP 200 Wall Check"]
    GBDT --> MD["Direct Markdown Render"]
    GATE --> MD
{{< /mermaid >}}

Training ran entirely on CPU (seconds on 16 cores, zero GPU VRAM): 217 newly crawled pages across 82 domains strictly disjoint from the 48-page suite, silver-labeled via Trafilatura + Readability consensus, trained into 48 depth-4 trees and exported as 40.9 KiB of static Go code. I also deleted 281 lines of legacy parser code to remove double DOM allocation, rendering Markdown directly from a single `x/net/html` tree.

## Two Trade-Off Experiments

### Keeping Page-Wall Checks Deterministic

I collected another 77 independent domains and trained a dual GBDT (block + page wall, 42.6 KiB total). On the 48-page frozen suite, the learned page wall caught only 2/4 (missing a STAT paywall and Zhihu QR login) and false-positived on 3 very short synthetic negatives, while deterministic page-wall rules held 4/4.

Deterministic rules aren't perfect either—on the 84-page unseen suite below, they caught 5/13 walls (missing 8). Even so, for low-frequency, high-impact wall detection at this dataset scale, deterministic checks remain steadier and far easier to debug.

### The Cost of Pushing Noise Down to 6.2%

The 40.9 KiB model's 10.4% noise rate on the 48-page set looked worse than Readability and WebXtract. I expanded training to 224 disjoint domains (399 pages), cleaned silver-label noise, and added a two-tier threshold (`0.45` high-precision + `0.25` fallback, 55.6 KiB).

Noise on the 48-page set dropped to 6.2% (matching Readability and beating WebXtract), but recall paid immediately: it lost 4 English main-content items and 77 headings on the 48-page set, and on 84 completely unseen pages (50 domains), recall dropped from 87.3% to 81.7%, tables from 81.8% to 63.6%, and headings from 82.5% to 69.2%.

In an agent `web_fetch` pipeline, missing body text, tables, or letting a login wall through costs far more than keeping 10% footer/nav links. Trading nearly 20 points of unseen-domain table fidelity for a few points of lower noise wasn't worth it, so I dropped the 55.6 KiB variant and shipped the 40.9 KiB build.

## Frozen-Suite Regression and Unseen-Domain Blind Test

Because the 48-page failures were inspected to fix rules and select variants, the table below is a **frozen-suite regression comparison** (the true blind test is the 84-page unseen suite that follows):

| Variant | Recall | Noise | Code | Tables | Headings | Login/Paywall | P50 / P95 Latency | Peak RSS |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Pure-Go Rules | 126/126 | 13.5% | 82.6% | 56.4% | 93.7% | 4/4 | 3.21 / 51.70 ms | 41.5 MiB |
| **Static Go GBDT** | **126/126** | **10.4%** | **82.6%** | **58.0%** | **95.7%** | **4/4** | **1.54 / 7.32 ms** | **36.8 MiB** |
| Expanded Two-Tier | 122/126 | 6.2% | 82.6% | 58.0% | 83.7% | 4/4 | 1.58 / 7.55 ms | 36.1 MiB |
| Readability | 84.1% | 6.2% | 0% | 0% | 0% | 0/4 | 11.06 / 132.42 ms | 677.1 MiB |
| WebXtract MD | 80.2% | 7.3% | 56.1% | 50.3% | 58.7% | 0/4 | 4.57 / 28.92 ms | 322.5 MiB |

On **84 completely unseen pages (50 domains)**, the 40.9 KiB static GBDT beat the Pure-Go Rules build across the board: 87.3% vs 84.5% recall, 10.1% vs 16.1% noise (-37%), 81.8% vs 45.5% tables, 82.5% vs 77.1% headings, 5/13 vs 3/13 login/paywall gating, and 7.13 ms vs 235.79 ms P95 latency (33x faster).

Final spot checks on two tricky Chinese real-world targets:

- 7 Hong Kong & Macau Traditional Chinese sites (HK Gov Press Releases, RTHK, unwire.hk, Macao Daily, Exmoo, Macau Gov Portal, MGTO): 100% body recall across all 7 sites in 0.51–4.50 ms, faster than WebXtract MD on every single site. HK Gov Press Releases kept its full Traditional Chinese financial table in 0.51 ms; Macao Daily yielded 1,476 clean characters, whereas WebXtract MD dumped 22,822 characters of navigation links and still returned `isArticle=false`.
- V2EX: live `?tab=tech` captured 50/50 titles (3.6 ms); two active threads captured full OP plus 28/28 and 45/45 replies (2.16–2.66 ms); login pages gated cleanly; a frozen 100-reply thread kept 99/100 replies, filtering out only floor #90's two-character "check-in" ("打卡").

Watching 40.9 KiB of static weights compiled straight into a Go binary emit a full page of clean Markdown in 7 ms—and trim nothing from a 100-reply V2EX thread except a single "check-in"—made the detour well worth it.

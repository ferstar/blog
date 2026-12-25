---
title: "Building Trio Pith, a Web Content Extractor with a 40 KB Static GBDT in Pure Go"
slug: "go-40kb-static-gbdt-web-fetch"
date: "2026-12-25T12:15:00+08:00"
tags: ["golang", "gbdt", "web-fetch", "html", "markdown", "ai-agent", "wasm", "trio-pith"]
description: "HTML extractors often lose code and tables. Trio Pith V1.0 embeds a 40.9 KiB GBDT in Go, recovering every body-text anchor and 59 of 60 tables across 70 pages. Try it in your browser with WASM."
---

> I am not a native English speaker; this article was translated by AI.

I tried the open-source `webxtract` (`webxtract@0.0.6`) for an agent’s web fetcher. It did a nice job preserving code blocks and tables in English documentation. On V2EX, a Chinese discussion forum, I got little more than a row of arrows. Peak memory for the Node process hit 338 MiB.

I liked the idea of compiling lightweight decision trees into the program and rendering Markdown directly. On an initial set of 15 real pages (7 Chinese, 8 English), WebXtract’s Chinese recall came in at 62% in text mode and 80% in Markdown mode. It cut off the ends of long Python docs and discarded too much of several pricing pages. Go used just 32–40 MiB on the same set. I couldn’t bring Node into a pure Go backend, so I wrote my own extractor in Go. I eventually named the standalone engine **Trio Pith** (CLI command `pith`, currently `V1.0`). Pith is the soft core of a stem, a nod to both the DOM tree and the 48 trees in the model.

## What 48 pages from unfamiliar domains revealed about the blacklist

I started by preserving Markdown structure (code fences, tables, headings) and filtering out noisy blocks in Go. On the original 15 pages, recall reached 98.5% for Chinese and 95.8% for English, or 97.1% overall. The extractor kept 56 of 58 code blocks, 34 of 38 tables, and 85 of 87 headings.

I suspected I’d overfit those 15 pages. I collected 48 more, half in each language, covering Chinese media, businesses and government sites, technical forums, long-form research in English, developer references, pricing pages, and short articles. Six pages presented a login, verification challenge, or paywall. The two sets shared no registrable domains. I froze the HTML offline and verified it with SHA-256 checksums.

On those 48 pages, recall dropped to 84.9%, code fidelity to 26.1%, and table fidelity to 9.4%. The extractor missed all four login or paywall pages that returned HTTP 200.

When I dug into the eight worst failures, I found that matching substrings in CSS class names could remove an entire layout container, taking the article with it.

- In Tencent Cloud’s API docs, `rno-toc-layout` matched `toc`. All 76 parameter tables vanished.
- In the Django docs, `sidebar-right` matched `sidebar`, taking out 214 code blocks and 106 headings.
- In the Docker CLI docs, `with-sidebar` matched `sidebar`, costing 93 code blocks, 9 tables, and 53 headings.
- In the Chinese Vue docs, `has-sidebar` matched `sidebar`, costing 36 code blocks and 18 headings.
- The short contact page at `kernel.org` put its body text inside `aside#featured`. A blanket rule that removed every `<aside>` emptied the page.

I protected ancestor layout containers and added checks for login prompts, QR sign-ins, and paywalls served with HTTP 200. This version, which I’ll call the Go rules baseline, recovered all 126 body-text anchors on the 48 pages. It preserved 82.6% of code blocks, 56.4% of tables, and 93.7% of headings, and caught all four HTTP 200 walls.

## Compiling a 40.9 KiB static GBDT into Go

Fixing the blacklist still left me with hardcoded class names and thresholds like `<20 words`, `30/150 words`, `3 links`, and `2× density`. Every new site meant more rules to maintain.

I switched block selection to gradient-boosted decision trees (GBDT) and exported the weights as static Go code. The model runs without an external runtime.

The same Go code, built on `golang.org/x/net/html`, computes 34 features for training and production inference. They cover character and word counts, the proportions of CJK characters, punctuation and digits, link density, DOM depth, sibling count, and semantic ancestors (`<main>`, `<article>`, `<nav>`, `<aside>`, `<footer>`, `<header>`). Other features capture code, tables, headings, form controls, relative position, and the lengths of neighboring blocks. The model uses no domain names, CSS classes, or site-specific exceptions. Sharing the feature code avoids training-serving skew. The largest difference I measured between Python and Go prediction probabilities was `8.44e-15`.

{{< mermaid >}}
flowchart LR
    HTML["Raw HTML"] --> DOM["Single x/net/html DOM"]
    DOM --> FE["Go 34-Dim Generic DOM Features"]
    FE --> GBDT["40.9 KiB Static Go GBDT (48 Trees, Depth 4)"]
    DOM --> GATE["Deterministic HTTP 200 Wall Check"]
    GBDT --> MD["Direct Markdown Render"]
    GATE --> MD
    MD --> CLI["CLI / HTTP Server (pith)"]
    MD --> WASM["Browser Zero-Backend (pith.wasm, 1.96 MiB gz)"]
{{< /mermaid >}}

Training took a few seconds on 16 CPU cores, with no GPU involved. I collected 217 new pages from 82 domains disjoint from the frozen 48-page set. Where Trafilatura and Readability agreed, I used their consensus as a silver label. The resulting 48 depth-four trees compiled down to 40.9 KiB of static Go weights. I also removed 281 lines of parser code so the renderer could produce Markdown straight from a single `x/net/html` tree, saving a second DOM allocation.

## Three experiments that shaped the extractor

### Why I kept rules for login screens and paywalls

I added 77 independent domains and trained two GBDTs, one for blocks and one for access barriers, totaling 42.6 KiB. On the frozen set, the page classifier caught two of four barriers. It missed a STAT paywall and a Zhihu QR login and incorrectly flagged three very short synthetic negatives. The rules caught all four. WebXtract and Readability each caught none.

On another 84 unseen pages from 50 domains, the rules caught only 5 of 13 barriers, up from 3 of 13 for the Go rules baseline. On that same set, the 40.9 KiB block model brought P95 latency down from 235.79 ms to 7.13 ms. Recall rose from 84.5% to 87.3% and table fidelity from 45.5% to 81.8%. With so few examples of access barriers and a high cost for mistakes, I found the rules more reliable and false positives easier to trace.

### Why I dropped the larger training set and the two-pass model

I tried two more elaborate models to reduce noise.

1. I expanded the training data to 399 pages from 224 disjoint domains, cleaned up the silver labels, and added a high-precision threshold of 0.45 with a fallback of 0.25. This 55.6 KiB model cut noise on the 48 pages from 10.4% to 6.2%, but lost four English body-text anchors and 77 headings. On the 84 unseen pages, recall fell from 87.3% to 81.7% and table fidelity from 81.8% to 63.6%.
2. I trained a two-pass GBDT that used neighboring blocks as context on 145 pages from 26 new, disjoint domains. I hoped to get noise down to 5%. The 54.8 KiB model actually pushed it up to 22.9% on the 70-page benchmark below.

For an agent reading a page, losing body text, flattening a table, or mistaking a login prompt for the article costs far more than keeping a few footer links. I stayed with the 40.9 KiB single-pass model.

## Five engines on 70 pages, including two more Go extractors

So far I’d compared speed and memory only against WebXtract and Mozilla Readability on Node. That gave compiled Go an obvious advantage over V8 and jsdom. I expanded the benchmark to **70 original HTTP 200 responses, 10 in each of seven categories, with 350 verification anchors**. The categories covered Chinese portals (Sina, NetEase, Tencent), international news (BBC, NPR, The Guardian), technical documentation (Docker, Kubernetes, Python, Go, Rust), encyclopedias and research, developer communities, pricing pages, and Traditional Chinese sites in Hong Kong and Macau. I added `go-readability v2.1.3` and `go-trafilatura v1.12.2`, building all three Go extractors under the same conditions and running them with `GOMAXPROCS=16`.

On the first run, Trio Pith preserved only 41.7% of tables, well behind WebXtract. Recall on technical documentation was 93.3%. I traced the losses to three parser bugs involving inactive tab panels, link formatting inside table cells, and escaping literal `<` characters in headings. I fixed all three in the shared parser and ported the fixes back to the main repository. Trio Pith then preserved 59 of 60 tables and recovered every documentation anchor. Heading fidelity rose four percentage points from 93.3%.

Here’s how the five engines performed on the same 70 pages after those fixes.

| Engine | Runtime | Recall | Noise | Code fidelity | Table fidelity | Heading fidelity | P50 / P95 latency | Peak RSS |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Trio Pith V1.0** | Go | **100.0%** | 11.4% | **98.2%** | **98.3%** | **97.3%** | **3.00 / 13.21 ms** | **69.2 MiB** |
| `go-readability v2.1.3` | Go | 91.0% | **4.3%** | 0%* | 0%* | 0%* | 5.53 / 25.45 ms | 74.7 MiB |
| `go-trafilatura v1.12.2` | Go | 87.6% | **4.3%** | 0%* | 0%* | 0%* | 7.82 / 54.17 ms | 157.5 MiB |
| `WebXtract MD` | Node | 85.7% | 9.3% | 98.0% | 66.7% | 60.4% | 6.48 / 44.45 ms | 361.2 MiB |
| `Mozilla Readability` | Node | 89.5% | **4.3%** | 0%* | 0%* | 0%* | 56.98 / 312.35 ms | 894.4 MiB |

*\*The benchmark used the plain-text output of `go-readability`, `go-trafilatura`, and Mozilla Readability. Those outputs contain no Markdown structure, so each scored 0% for code, table, and heading fidelity.*

{{< trio-pith-embed mode="benchmarks" >}}

Even among the Go engines, the single DOM and static trees paid off. At P95, `go-readability` took 1.9 times as long and `go-trafilatura` took 4.1 times as long. Trio Pith used less than half the memory of `go-trafilatura`. Both Go alternatives kept less noise. I accepted those extra percentage points to preserve Markdown code blocks and tables and recover all the anchors on difficult pages. On pricing pages, for instance, WebXtract fell to 36.7% recall and Readability to 43.3%. Trio Pith got every anchor after the fixes.

Spot checks on seven Traditional Chinese sites in Hong Kong and Macau recovered the full body text in 0.51–4.50 ms, beating WebXtract MD on all seven. On Macao Daily, Trio Pith extracted 1,476 characters of clean text. WebXtract MD returned 22,822 characters of navigation links and set `isArticle=false`. On a frozen V2EX thread with 100 replies, Trio Pith kept 99. The one it dropped was reply 90, just two characters long, “打卡” (“checking in”).

## Running the Go extractor in a 1.96 MiB browser WASM module

With no cgo or external runtime dependencies, I could build `pith.wasm` with `GOOS=js GOARCH=wasm`. After `gzip -9`, the module weighs 1.96 MiB, including the Go runtime, `x/net/html`, and the 40.9 KiB of static weights. A static page runs the Go engine entirely in the browser.

I ran the full HTML5 snapshots of eight public pages in the browser at the default threshold of 0.20. Each pair shows the size of the original HTML and the resulting Markdown.

- Docker docs: 387.4 KiB → 68.1 KiB (−82.4%)
- Wikipedia’s Markdown article: 328.4 KiB → 55.6 KiB (−83.1%)
- V2EX thread: 178.6 KiB → 25.0 KiB (−86.0%)
- Chinese Vue docs: 151.3 KiB → 18.5 KiB (−87.7%)
- Hong Kong government financial release: 21.7 KiB → 5.3 KiB (−75.6%)
- Fly.io pricing: 99.3 KiB → 6.3 KiB (−93.7%)
- Macau government portal: 82.9 KiB → 3.5 KiB (−95.7%)
- Stanford Encyclopedia of Philosophy entry on the history of computing: 67.4 KiB → 50.0 KiB (−25.9%)

Paste raw HTML5 or import a local `.html` file and the result appears in milliseconds, without a Run button. In the GBDT view, move the threshold slider and inspect each block’s score and 34 features. The benchmark above plots the Pareto frontier as a bubble chart and compares the engines on a six-axis radar chart.

{{< trio-pith-embed mode="playground" >}}

Seeing those same 40.9 KiB of weights power the Go backend in a five-engine benchmark and run locally in a 1.96 MiB browser module was satisfying. Seeing the extractor drop just one “checking in” from a hundred V2EX replies made the whole detour worthwhile.

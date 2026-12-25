---
title: "After Handwritten Rules Wiped Out 214 Code Blocks, I Compiled 40 KB of Decision Trees into Go"
slug: "go-40kb-static-gbdt-web-fetch"
date: "2026-12-25T12:15:00+08:00"
tags: ["golang", "gbdt", "web-fetch", "html", "markdown", "ai-agent", "wasm", "trio-pith"]
description: "HTML extractors often lose code and tables. Trio Pith V1.0 embeds a 40.9 KiB GBDT in Go, recovering every body-text anchor and 59 of 60 tables across 70 pages. Try it in your browser with WASM."
---

> I am not a native English speaker; this article was translated by AI.

I tried the open-source `webxtract@0.0.6` for an AI agent’s web fetcher. It preserved code blocks and tables nicely in English documentation, but on V2EX, a Chinese discussion forum, I got little more than a row of arrows and a Node process that peaked at 338 MiB.

I couldn’t add Node to my pure Go backend. I borrowed WebXtract’s approach and compiled a set of small decision trees into Go to pick out the body of a page and render it directly as Markdown.

## When a page with a sidebar counts as a sidebar

I started with 15 pages, seven in Chinese and eight in English. WebXtract recovered 62% of the Chinese text anchors in plain-text mode and 80% in Markdown mode. It cut off the ends of long Python docs and left out much of the information on pricing pages.

My first Go implementation filtered out noisy blocks and preserved code fences, tables, and headings when rendering Markdown. It used 32–40 MiB on the same pages. Recall came to 98.5% for Chinese and 95.8% for English, or 97.1% overall. It kept 56 of 58 code blocks, 34 of 38 tables, and 85 of 87 headings.

Those numbers looked suspiciously good for a test set I’d been tuning against. I collected 48 more pages, 24 in each language, excluding any registrable domain in the original set. I included Chinese media, business and government sites, developer forums, long-form research in English, developer references, pricing pages, and pages with very little text. Six required a login, a verification step, or a subscription. I saved the raw HTML locally and used SHA-256 checksums to make sure each run saw the same input.

On the new pages the extractor kept fewer than one table in ten. Some requests returned HTTP 200, but the agent got a login prompt or a paywall.

I looked through the eight worst failures. A layout container in the Docker CLI docs had the class `with-sidebar`. As the name suggests, the layout includes a sidebar. My filter dropped any node whose class name contained `sidebar`. The rest of the page lived under that same node, so out went 93 code blocks, nine tables, and 53 headings.

The same substring matched `sidebar-right` in the Django docs, taking all 214 code blocks and 106 headings with it. The Chinese Vue docs lost 36 code blocks and 18 headings to `has-sidebar`. In Tencent Cloud’s API reference, matching `toc` in `rno-toc-layout` was enough to wipe out all 76 parameter tables.

Even filtering by tag alone could empty a page. The short contact page on `kernel.org` had all its text inside `aside#featured`, and I was dropping every `<aside>`.

I protected layout containers that held the article and added rules for login prompts, QR sign-ins, and paywalls served with HTTP 200. Rerunning the same 48 snapshots recovered every body-text anchor. Nearly half the tables were still missing.

| 48 frozen pages | Body recall | Code fidelity | Table fidelity | Heading fidelity | Access barriers detected |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Before the fixes | 84.9% | 26.1% | 9.4% | — | 0/4 |
| After the fixes (Go rules baseline) | 126/126 | 82.6% | 56.4% | 93.7% | 4/4 |

## Running 48 decision trees on a single DOM tree

The code still had a long list of hardcoded class names and thresholds. Should a block with fewer than 20 words get cut? That’s a risky call on a page like the one on `kernel.org`. Every new site gave me reason to revisit the other cutoffs, too, including 30 or 150 words, three links, and a twofold difference in density.

An `<aside>` full of links looks quite different from one containing a single paragraph of contact details. I used gradient-boosted decision trees (GBDT) to score each block based on its contents and its position on the page. The model has no domain names, CSS classes, or site-specific exceptions.

Each block gets 34 features. Text features include character and word counts and the proportions of CJK characters, punctuation, and digits. Structural features include link density, DOM depth, sibling count, relative position, and the lengths of the preceding and following blocks.

Other features flag code, tables, headings, and form controls, and record semantic ancestors such as `<main>`, `<article>`, `<nav>`, `<aside>`, `<footer>`, and `<header>`.

I used the same Go feature extractor built on `golang.org/x/net/html` to generate training data and run inference in production. That keeps even details like word counting consistent. The largest absolute difference I measured between the Python and Go prediction probabilities was `8.44e-15`.

For training I collected 217 pages from 82 domains that didn’t overlap with the frozen set. I used the passages that Trafilatura and Readability agreed on as silver labels. Training took a few seconds on 16 CPU cores with no GPU. The 48 depth-four trees exported to 40.9 KiB of static weights in Go.

I removed 281 lines of parser code. The extractor now parses the HTML once and uses the same DOM for block selection and Markdown rendering. I named the standalone engine **Trio Pith**. Pith is the soft tissue at the center of a stem, a nod to both the DOM tree and the 48 decision trees. The CLI is `pith` and the current version is `V1.0`.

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

I collected 84 pages from 50 previously unseen domains and ran both the new extractor and the Go rules baseline on them. Body recall improved modestly. The extractor now kept four out of five tables, and P95 latency fell from over 200 milliseconds to single digits.

| 84 pages from unseen domains | Body recall | Table fidelity | P95 latency | Access barriers detected |
| :--- | ---: | ---: | ---: | ---: |
| Go rules baseline | 84.5% | 45.5% | 235.79 ms | 3/13 |
| Single-pass GBDT + page rules | 87.3% | 81.8% | 7.13 ms | 5/13 |

## Keeping rules for access barriers and a single pass for body text

That last column bothered me. Instructions for scanning a QR code can look like a perfectly readable paragraph. A block classifier can separate them from the navigation links and still leave the agent reading a login prompt.

I added 77 independent domains and trained a second GBDT to classify entire pages. Together the two models weighed 42.6 KiB. On the four HTTP 200 barriers that the rules had caught, the page model detected only 2/4. It missed the STAT paywall and Zhihu’s QR sign-in. WebXtract and Readability each scored 0/4.

The page model also blocked three very short synthetic examples of legitimate pages. The rules missed some barriers on unfamiliar sites, too, but I could trace a false positive back to the exact rule that fired. With so few examples to train on, I kept the rules for page-level checks.

I also tried to get rid of the stray footer links in the extracted text. I expanded the training set to 399 pages from 224 distinct domains, cleaned up the silver labels, and tried a high-precision threshold of 0.45 with a fallback of 0.25.

| Retest on the 48 frozen pages | Noise | Additional English body anchors lost | Additional headings lost |
| :--- | ---: | ---: | ---: |
| Original model | 10.4% | — | — |
| Two thresholds (55.6 KiB) | 6.2% | 4 | 77 |

Noise went down, but some English text and headings went with it. On the 84 pages from unseen domains, recall fell to 81.7% and table fidelity to 63.6%. On a pricing page, I’d rather give the agent a few extra footer links than a table where it can’t tell which price goes with which plan.

Another option was to score each block once, then use the scores of its neighbors as context for a second pass. I trained a 54.8 KiB two-pass GBDT on 145 pages from 26 new, disjoint domains, hoping to bring noise down to 5%.

I picked 70 real pages and marked examples of what to keep and what to drop on each one. When I ran both models on them, the two-pass model came in at 22.9% noise, about twice the single-pass rate. I kept the single pass.

## Testing two more Go libraries on the same 70 pages

Until then, my comparisons of speed and memory use had been against WebXtract and Mozilla Readability on Node, both carrying the overhead of V8 and jsdom. I added `go-readability v2.1.3` and `go-trafilatura v1.12.2`. I built all three Go extractors under the same conditions and ran them with `GOMAXPROCS=16`.

The 70 raw HTTP 200 responses covered seven categories, ten pages each. Chinese portals included Sina, NetEase, and Tencent. International news included the BBC, NPR, and The Guardian. The technical documentation covered Docker, Kubernetes, Python, Go, and Rust. The other categories were encyclopedias and research, developer communities, pricing pages, and Traditional Chinese sites in Hong Kong and Macau. Each page had three body anchors and two noise anchors, for 350 checks in all.

On the first run, Trio Pith preserved only 41.7% of tables, well behind WebXtract. Recall on technical documentation was 93.3%. I traced the losses to three parser bugs involving inactive tab panels, links inside table cells, and escaping literal `<` characters in headings. I fixed all three and ported the changes back to the main repository. On the next run, Trio Pith kept 59 of 60 tables and recovered every body anchor in the technical docs. Heading fidelity rose four percentage points from 93.3%.

| Engine | Runtime | Recall | Noise | Code fidelity | Table fidelity | Heading fidelity | P50 / P95 latency | Peak RSS |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Trio Pith V1.0** | Go | **100.0%** | 11.4% | **98.2%** | **98.3%** | **97.3%** | **3.00 / 13.21 ms** | **69.2 MiB** |
| `go-readability v2.1.3` | Go | 91.0% | **4.3%** | 0%* | 0%* | 0%* | 5.53 / 25.45 ms | 74.7 MiB |
| `go-trafilatura v1.12.2` | Go | 87.6% | **4.3%** | 0%* | 0%* | 0%* | 7.82 / 54.17 ms | 157.5 MiB |
| `WebXtract MD` | Node | 85.7% | 9.3% | 98.0% | 66.7% | 60.4% | 6.48 / 44.45 ms | 361.2 MiB |
| `Mozilla Readability` | Node | 89.5% | **4.3%** | 0%* | 0%* | 0%* | 56.98 / 312.35 ms | 894.4 MiB |

*\* This benchmark used the plain-text output of `go-readability`, `go-trafilatura`, and Mozilla Readability. Those outputs contain no Markdown structure, so each scored 0% for code, table, and heading fidelity. Latency pools three runs. RSS is the median of the three peaks.*

Among the Go engines, `go-readability` took 1.9 times as long as Trio Pith at P95 and `go-trafilatura` took 4.1 times as long. The latter also used more than twice as much memory. Both libraries did a better job of filtering out noise.

What about the pricing information that went missing in the first tests? On pricing pages, WebXtract managed 36.7% recall and Mozilla Readability 43.3%. After the fixes, Trio Pith recovered every anchor.

In a separate spot check on seven Traditional Chinese sites in Hong Kong and Macau, Trio Pith recovered the full text in 0.51–4.50 ms, beating WebXtract MD on all seven. On Macao Daily, Trio Pith returned 1,476 characters of article text. WebXtract MD returned 22,822 characters of navigation links and set `isArticle=false`.

To compare engines independently of Markdown formatting, switch the vertical axis of the bubble chart to `Body recall`. The horizontal axis shows P95 latency and bubble area represents peak RSS. Clicking an engine in the legend toggles it in both the Pareto frontier plot and the six-axis radar chart.

{{< trio-pith-embed mode="benchmarks" >}}

## Compiling the Go extractor to WASM for the browser

The extractor is pure Go, with no cgo or external inference runtime. I built `pith.wasm` with `GOOS=js GOARCH=wasm`. The module comes to 1.96 MiB after `gzip -9`, including the Go runtime, `x/net/html`, and the static weights. A static page can run the whole extractor locally in the browser.

I loaded full HTML5 snapshots of eight public pages into the playground and ran them in the browser at the default threshold of 0.20.

| Page | HTML | Markdown | Size change |
| :--- | ---: | ---: | ---: |
| Docker docs | 387.4 KiB | 68.1 KiB | −82.4% |
| Wikipedia’s Markdown article | 328.4 KiB | 55.6 KiB | −83.1% |
| V2EX thread | 178.6 KiB | 25.0 KiB | −86.0% |
| Chinese Vue docs | 151.3 KiB | 18.5 KiB | −87.7% |
| Hong Kong government financial release | 21.7 KiB | 5.3 KiB | −75.6% |
| Fly.io pricing | 99.3 KiB | 6.3 KiB | −93.7% |
| Macau government portal | 82.9 KiB | 3.5 KiB | −95.7% |
| Stanford Encyclopedia of Philosophy entry on the history of computing | 67.4 KiB | 50.0 KiB | −25.9% |

The Stanford article kept most of its original size. The Macau government page shrank to a small fraction of its HTML. To see what got filtered out, pick a sample, switch to `GBDT · 34D`, and expand a block to inspect its score and all 34 features. Move the threshold slider to see which blocks switch from `KEEP` to `DROP`. You can also paste raw HTML5 or import a local `.html` file. The result appears in milliseconds, with no Run button to click.

{{< trio-pith-embed mode="playground" >}}

My first attempt at reading V2EX had given me little more than a row of arrows. In a separate test on a saved thread with 100 replies, the extractor kept 99. The only one it dropped was reply 90, just two characters long, “打卡” (“checking in”).

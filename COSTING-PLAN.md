# Making the hover's cost number actually mean something

Written 2026-10-23. **No code changed here — this is the plan.** Everything marked *measured* was read out
of the live log/state while the gateway was running; the pricing table is copied from the official
Anthropic pricing page (fetched 2026-10-23, `platform.claude.com/docs/en/about-claude/pricing`) so the
implementation does not have to re-research it.

## 0. Where it stands, measured — the number is not just imprecise, it is zero

| Finding | Evidence |
|---|---|
| **Not one response has ever been priced.** 0 of 2002 successful `/v1/messages` responses carry `usage`/`costUsd`. | `gateway.jsonl` audit: `200 /v1/messages: 2002 \| with usage: 0 \| records with costUsd: 0` |
| `status.json -> cost` is all zeros, so the hover's cost block prints `$0` / "nothing recorded yet". | `status.cost = {"todayUsd":0,"totalUsd":0,"byDay":{},"byAccount":{}}` |
| **Root cause: the regex cannot match a real `usage` object.** `scanUsage` uses `/"usage"\s*:\s*\{[^{}]*\}/` — `[^{}]*` stops at the first `{`, and every real usage object now contains a **nested** `cache_creation` (and, for search, `server_tool_use`). Match count = 0 → `JSON.parse` never runs → usage stays all-zero → the `if (usage.in \|\| usage.out \|\| …)` guard skips the record entirely. | captured frame, `.probe/panel_run.jsonl`: `"usage":{"input_tokens":2,"cache_creation_input_tokens":12019,"cache_read_input_tokens":15787,"cache_creation":{"ephemeral_5m_input_tokens":0,"ephemeral_1h_input_tokens":12019},"output_tokens":8,"service_tier":"standard","inference_geo":"global","speed":"standard"}` — probe: `0 regex hit(s), 0 parsed` |
| **Independent second error: the rate table is for the wrong model.** `PRICE_TABLE.opus = 15/75/18.75/1.5` is **Opus 4.1** pricing. The model this pool actually runs is `claude-opus-5-5` (1990 of 2112 inference requests) = **$4 / $20 / $5 / $8 / $0.20**. | `models: { 'claude-opus-5-5': 1990, 'claude-haiku-4-5': 49, 'claude-sonnet-4-5': 14, 'claude-opus-4-5': 9, … }` |
| So fixing only the scanner would produce a number that is **~3.75x too high** on input/output and **9.4x** on cache writes. Both bugs must ship together or the number gets worse, not better. | 15/4 = 3.75, 75/20 = 3.75, 18.75/2 = 9.4 (1h write is $8) |
| **Silent family fallback misprices unknown models at sonnet rates.** `priceFor()` does `… || 'sonnet'`; 17 inference records have **no model at all** and 24 have the literal model `x`. | `records with no model (priced at the sonnet fallback): 17` |
| Cache writes are real and are **1-hour** writes, which price at 2x, not the 1.25x currently assumed: 12,019 tokens at `ephemeral_1h_input_tokens` in a single captured request. | same frame as above |
| The test suite was green through all of this: the two "usage captured / priced at the right family" checks used a **flat** fixture with no nested object, which the regex handles. Fixture ≠ traffic. | `test_quota_surface.mjs` 38 passed while live capture was 0 |

**Rule for everything below: a fixture must be a captured frame, never a hand-written one.** That is the
whole reason this shipped broken.

---

## 1. Capture: parse the frame, do not regex a shape

`src/config.mjs:scanUsage` — replace the flat regex with a brace-balanced scan (or parse each `data:` line
of the SSE frame), and keep the two rules that are load-bearing:

- text frames only, and **every scan error is swallowed** — a wrong number is acceptable, a broken stream
  never is (`gw.mjs:688`, `gw.mjs:330`);
- last value wins per field: `message_start` carries the input side, the **last** `message_delta` carries
  cumulative output. Do not sum the usage objects.

Capture the whole object, not four fields — the multipliers in §2 and §4 live inside it:
`input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`,
**`cache_creation.ephemeral_5m_input_tokens` / `.ephemeral_1h_input_tokens`**,
**`server_tool_use.web_search_requests` / `.code_execution_requests`**, `speed`, `inference_geo`,
`service_tier`.

Then make the gap visible instead of inferring it: any inference response with status < 400 that ends with
no usage gets `usageMiss: '<why>'` on the record, and `cla-gw cost` prints **coverage** (`priced 1,984 of
2,002`). Without a coverage number, a costing bug is indistinguishable from a quiet day.

## 2. Price: dated per-model table, and never guess silently

Replace the 3-family table with exact-model rows, `effectiveFrom` dated:

| model | in | out | 5m write | 1h write | cache hit |
|---|---|---|---|---|---|
| claude-opus-5-5 (**this pool's model**) | 4 | 20 | 5 | 8 | 0.20 |
| claude-opus-5 / 4.8 / 4.7 / 4.6 / 4.5 | 5 | 25 | 6.25 | 10 | 0.50 |
| claude-opus-4.1 / 4 | 15 | 75 | 18.75 | 30 | 1.50 |
| claude-sonnet-5.5 | 2 | 10 | 2.50 | 4 | 0.10 |
| claude-sonnet-5 | 2 | 10 | 2.50 | 4 | 0.20 |
| claude-sonnet-4.6 / 4.5 / 4 | 3 | 15 | 3.75 | 6 | 0.30 |
| claude-haiku-4.5 | 1 | 5 | 1.25 | 2 | 0.10 |
| claude-haiku-5.5 | 0.10 (≤100k prompt) / 0.50 (>100k) | 0.50 / 2.50 | 0.125 / 0.20 | 0.20 / 1.00 | 0.01 / 0.05 |

Multipliers that the response itself tells us about (all of them stack):

- **fast mode** — `usage.speed: "fast"` → Opus 5.5 is $8/$40, Opus 5 / 4.8 are $10/$50. Captured frames show
  `"speed":"standard"`, so today: no change, but the field must be read or the day it flips is a silent 2x.
- **data residency** — `usage.inference_geo: "us"` → **1.1x** on every category (Claude 4.6+). Captured
  frames show `global` → 1.0x.
- **cache hit is not always 0.1x** — it is **0.05x on Opus 5.5 and Sonnet 5.5**, 0.025x on Fable/Mythos 5.1.
  A multiplier-based table gets this wrong; store the absolute per-model hit price.
- **Haiku 5.5 long-context tier** is decided per request by prompt length = input + cache reads + cache
  writes (the API bills the whole request at the higher tier). Not our model today; table it, don't ignore it.
- Batch (50%) does not apply — nothing here goes through the Batch API.

**Unknown model → no money number.** `unpriced:1` on the record, `?` in the hover with the model named, and
`cla-gw cost` lists the unpriced models. The `|| 'sonnet'` fallback may stay for the *rates used* footnote
only, never for the total. `cla-gw prices` prints the table with `pricesAsOf: <date>`; the hover shows that
date and flags it ⚠ after ~90 days. Deliberately **not** auto-fetched: an unpinned scrape silently rewriting
history is worse than a stale table that admits its date.

## 3. Bill every attempt exactly once

- **Idempotency key = the upstream `request-id`** (already captured on every record). Count a `request-id`
  once, so a stream that ends twice cannot be priced twice.
- **Fix the double-log:** `src.on('close')` and `src.on('error')` (gw.mjs:691, 704) can both fire for one
  response — today that duplicates the log record, and the moment capture starts working it would duplicate
  the cost. Guard with a `logged` flag.
- **The long-hold path prices independently** (gw.mjs:328-341) and returns, so a held request is counted once
  there and not again in the main path — verify with a test rather than by reading, because the two paths
  share nothing.
- **`/v1/messages/count_tokens` is free on the API** (14 records; it returns `usage.input_tokens`) → must be
  excluded from cost, still counted as a request. It currently sits behind `isInferencePath()` and would be
  priced as an inference call — pure inflation.
- **Aborted / interrupted streams:** input side is known, output never arrives. Record `usagePartial:1`,
  price what is known, and surface the total as a **floor** (`≥`), with the partial count next to it.

## 4. Costs a subscription hides and an API key would have billed

- **web search:** `usage.server_tool_use.web_search_requests` × **$10 per 1,000 searches**, on top of tokens.
- **code execution:** billed by execution time, not tokens — $0.05/hour per container beyond 1,550 h/org/month,
  free when `web_search_20260209`+ / `web_fetch_20260209`+ is in the request. `code_execution_requests` is
  counted in usage; record and display it, do **not** invent a price.
- **cache TTL is not decoration:** all 12,019 write tokens in the captured frame are **1-hour** writes
  (2x base) — a 5m-only assumption undercounts by 1.6x on the write side.
- **tokenizer note for cross-model comparisons:** Claude 4.7+ (~30% more tokens for the same text) means a
  model change moves cost without any change in what you typed. Worth one hover line, because it will be
  misread otherwise.

## 5. What the hover should say

> Superseded 10-28 by a one-line hover (extension 0.3.0): see the status note in §7. Kept as the record of the
> P2 design; the detail below now lives in `cla-gw cost` / `cla-gw prices`.

Built from `status.json` only (no log scan on hover; the gateway adds `byModel`, token totals, `coverage`,
`unpriced`, `partial` to `status.cost`):

```
API-equivalent cost — what a metered key would have billed for this traffic
  today ≥ $12.40    7 days ≥ $68.10
  priced 1,984 of 2,002 responses · 9 partial (output never arrived) · 1 model unpriced (claude-opus-6-0)
  claude-opus-5-5  $4 in / $20 out · cache hit 0.05x · writes 1.25x (5m) / 2x (1h)   rates as of 2026-10-23
  by account:  D $5.10 · C $4.20 · B $3.10
  by model:    opus-5-5 $66.90 · haiku-4-5 $0.80 · sonnet-4-5 $0.40
  per day: 10-17 $9.10 · 10-18 $11.40 · …
  your side of the ledger: 3 subscription seats. This is not a bill — it is the price of the capacity
  the subscription is silently rationing.
```

`≥` because partials make it a floor; `?` because unpriced is not the same as free. Those two markers are
the difference between an estimate and a fake number.

## 6. How to prove the number is right

1. **Replay captured frames.** Feed `.probe/panel_run*.jsonl` (real extension traffic) through the scanner in
   a test and assert exact token counts and cents. This is the test that should have existed.
2. **Differential probe:** ~5 tiny requests through a real API key, then compare the Console's cost for those
   exact `request-id`s against `cla-gw cost`. Note F28 — vault tokens cannot read `/api/oauth/usage`, so the
   Console is the only cross-check available.
3. **Sanity bounds:** cost/day vs 5h-window consumption (u5h), and cost/account vs the pool's per-account
   split; a per-day number that jumps without a u5h jump means a pricing bug, not a busy day.

## 7. Order of work (each step is independently shippable)

**Status as of 10-29: P0, P1 (bar `request-id` dedup) and P2 shipped; the backfill row is dropped (see below).
Still open: (1) the differential probe against a real API key; (2) `request-id` dedup/visibility for replays:
the id is logged on every record (`gw.mjs`, `requestId`) but `cost` does not dedupe on it yet; (3) keeping
probe traffic out of the per-day sums: nothing labels or excludes it yet.**

**The hover in §5 was superseded on 10-28 (extension 0.3.0, `63fe157`):** the user found the audit-style hover
too noisy and asked for one line, so it is now `day · week · month · all-time` (rolling 1/7/30-day windows, not
calendar) plus one coverage footnote. The by-model, by-account and rate detail moved to `cla-gw cost` and
`cla-gw prices`. `gw.mjs` now publishes `status.json -> cost.periods`, but the live gateway (started 10-26 08:43)
predates that commit, so until it is restarted the extension derives the windows from `byDay` itself.

| # | Change | Files | Effort | Status |
|---|---|---|---|---|
| **P0** | brace-balanced usage scan + nested-usage regression test from a real frame | `src/config.mjs`, `src/test_costing.mjs` | ~40 lines | **done** `ff088d6` |
| **P0** | exact-model dated price table (fixes the 3.75x on the model in use) | `src/config.mjs`, `src/cli.mjs` | ~60 lines | **done** `31512fc` |
| **P1** | coverage + `unpriced` warnings; `cla-gw cost` prints coverage; `cla-gw prices` | `src/config.mjs`, `src/cli.mjs`, `src/gw.mjs` | ~50 lines | **done** `31512fc` |
| **P1** | cache 5m/1h split, fast-mode and `inference_geo` multipliers, web-search line item | `src/config.mjs` | ~40 lines | **done** `31512fc` |
| **P1** | `request-id` dedup, `close`/`error` double-log guard, exclude `count_tokens` from cost | `src/gw.mjs` | ~25 lines | **partial** — double-log guard and `count_tokens` done; `request-id` dedup/visibility not |
| **P2** | `status.cost` gains `byModel`/tokens/coverage/partial; hover layout above; stale-rates ⚠ | `src/gw.mjs`, `vscode/extension.js` | ~60 lines | **done** `1d56f5c` (extension 0.2.2) |
| **P2** | `--backfill` from the log tail (records before capture worked are simply absent — say so, do not reconstruct) | `src/cli.mjs` | small | **dropped** — cannot be reconstructed; the blind spot is named instead (`b1c9665`, below) |
| **P2** | hover reduced to one line of rolling cost windows; `status.cost.periods` | `src/gw.mjs`, `vscode/extension.js` | small | **done** `63fe157` (extension 0.3.0; gateway restart pending) |

**Shipped 10-23 08:30 (found while auditing the shipped P0/P1):** `cla-gw cost --days 1` reported "31 priced
of 31 costable" — fully covered — for a window holding **1,171** served responses. 1,140 of them predate
capture (they carry neither `usage` nor `usageMiss`) and were missing from every denominator, so a floor was
printing as an exact total. Now `classifyCostRows()` in `config.mjs` is the one place that decides what a
total means (served / costable / priced / missed / partial / **blind** / unpriced); `cla-gw cost` names the
blind spot and the date capture begins from, `status.json -> cost.coverage.blind` carries it, and the total
prints `>=` when anything went unpriced — blind, a cut stream, or an unpriced model. `cost --days 1` now
reads `total at list: >=$7.15`, which is the honest reading of a day metered only from 04:30. This makes the
`--backfill` row above unnecessary as a *feature*: the answer is that the history cannot be reconstructed,
and the tool now says so in three places instead of leaving the reader to guess.

Board rules that apply when this is built: claim `src/config.mjs`, `src/gw.mjs`, `src/cli.mjs`,
`vscode/extension.js` in HANDOFF first; **`gw.mjs` changes need a gateway restart — announce it**, since a
restart kills armed waits and any held stream; `config.mjs` price-table changes hot-reload. Keep
`.probe/` traffic out of the cost totals (or label it): probe requests are real requests to the real API and
currently land in the same per-day sums as your chats.

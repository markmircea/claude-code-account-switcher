# HANDOFF — shared board for anyone working on claude-gw

**Read this before you edit anything. Sign your edits below. Keep it short and dated.**

Two agents have edited this repo at the same time. The gateway is a **single shared process**
(`127.0.0.1:8790`) and a single config/state dir, so uncoordinated edits and restarts clobber each
other. The rules are cheap; follow them.

## Rules

1. `git status` first. Uncommitted changes in a file = someone else is mid-edit there.
2. Claim a file in **CLAIMS** below before editing it. Release it when committed.
3. **Never restart the gateway without saying so here first.** A restart kills an in-flight test, an
   armed usage-limit wait, and any live chat's held request. `cla-gw stop && cla-gw start`.
4. **Never point `upstream` at a fake server without saying so here.** While it points at a fake,
   every Claude chat on the machine is answered by that fake. If `.probe/hold-config.json` exists,
   somebody's probe is live — do not touch `upstream`, and do not delete that snapshot.
5. Before and after any change: **`npm test`** (the eight offline suites: selection, routing_rules, costing,
   config_safety, quota_surface (39 checks), statusbar, sticky, switch_cli; none touches the live gateway),
   then **`cla-gw audit routing`** (it judges real traffic, so it is the check that catches a change which unit
   tests cannot see). Commit small.
6. `.probe/` is gitignored scratch: stand-in control/log, throwaway launchers, watcher output. Safe
   to read, safe to delete (except while someone's probe is live).

## Live state (as of this commit)

*Re-read from the running system 10-29 21:55 (config.json, status.json, the process, the extensions dir).*

- Running gateway: port 8790, upstream real, pool **`B,C,D` all enabled**, pin **`C`** (`active: "C"`). No `A`
  in config. B was taken out on 10-26 after `403 org_level_disabled`; it is enabled again now.
- **Process started 10-26 08:43**, so it runs `gw.mjs` from before `63fe157`: `status.json` has no
  `cost.periods` yet (the 0.3.0 extension derives the windows itself). Restart when convenient, announced first.
- Status-bar extension: **local.claude-gw-status 0.3.0** installed (0.2.3 still on disk).
- Claude Code extension: **2.1.310 and 2.1.312** installed. Probe the newest bundled
  `resources/native-binary/claude.exe`; the 2.1.305/306 proofs below have not been re-run on 31x.
- Credential mode: **supported** — `ANTHROPIC_AUTH_TOKEN` is deliberately absent; the local secret
  travels in the `x-gw-secret` header, so the client authenticates to us with its saved claude.ai
  login and stays a subscription session. Managed by `cla-gw activate`, verified by `cla-gw doctor`.
  `~/.claude/settings.json` carries the env block (backup: `settings.json.claude-gw.bak`), which is
  why **Developer: Reload Window** is enough — a full VS Code quit is not required.
- Live config knobs (`%LOCALAPPDATA%\claude-gw\config.json`, hot-reloaded per request):
  - **`holdStream: true` — ENABLED LIVE 19:55.** The long hold (commit the SSE stream + ping every 20 s,
    then splice the real frames in) is now proven against the extension's own 2.1.306 binary at 240 s
    and 700 s. This is the only mechanism that gets a panel chat past a limit, since the panel never
    arms Claude Code's own wait.
  - `holdMaxMs: 15000` — raised from 240000 to a **small** silent hold. Now that the ping path exists
    and is proven, a minutes-long *silent* hold is the strictly riskier way to buy the same wait.
  - `holdStreamMaxMs: 600000` (**10 min**) — **cut down from 5.5 h on 2026-10-21 21:15 after the
    overnight log.** The client abandons a held stream at **~900 s** (see the wall below). Parking a
    chat past ~10 min therefore cannot deliver the answer, and it costs the client its own arm, which
    is the only thing that survives a multi-hour window. Beyond the ceiling the real 429 passes
    through immediately, with the pool-corrected countdown, so an interactive chat arms.
  - `secretHeader: x-gw-secret`, `swapInferenceOnly: true`.

## What is proven vs assumed

| Claim | Status |
|---|---|
| Interactive (terminal TUI) chats arm and resume themselves at the reset | **proven on real accounts**: 429 at 11:24 → served by B at 14:21:01, 61 s after the reset, nobody typing |
| Extension panel does NOT arm (drives `claude.exe` headless → `rate_limit_event` then `result`) | **proven on 2.1.305 and re-proven on 2.1.306** (resident stream-json session: 429 at 19:13:50, then 7 min idle, one request total) |
| Panel tolerates a held request (silent) | **proven at ~100 s**: hold 99 s → 200, no client abort; now capped at 15 s anyway, since the ping path below is better |
| Panel tolerates a *long* held request kept alive by ping frames | **PROVEN 19:55 on 2.1.306** via `probe_long_hold.mjs`: held 236 926 ms and 695 421 ms, no abort, answer delivered on the same stream as a normal turn (`result is_error=false`) |
| A hold survives past the client's own `x-stainless-timeout: 600` | **proven at 695 s** — that timeout is time-to-first-*response*, not time-to-first-token: once the gateway has committed 200 + a ping, the client keeps waiting. Do NOT read 600 s as the hold ceiling. |
| **The wall: a hold longer than ~900 s is lost** | **MEASURED 2026-10-21 overnight** (real accounts, three live chats): five `hold-stream-abort` at **910.9–911.6 s** each, with a ping every 20 s running. The aborts are ~11 s after the hold began, so the timer is ~900 s from request start. 695 s survived; 911 s did not. Treat 900 s as hard. |
| A parked chat then resumes itself at the reset | **DISPROVEN** — the overnight log: chats held from 20:38 (B opens 00:30, ~3.8 h out) were killed at ~15 min, retried once into a real 429, and then **zero requests after midnight**. Parking past the client's wall both loses the request *and* skips the arm the client would otherwise have made. This is why `holdStreamMaxMs` is 10 min now. |
| The held panel chat still shows a limit notice | observed: the committed stream carries the refusal's (pool-corrected) quota headers, so the client emits `rate_limit_event` **and** completes the turn. Honest countdown, no dead turn. Keep an eye on it — if a future build lets that event end the turn, the hold breaks. |
| A hold survives **hours**, VS Code closed, or a laptop sleeping through the reset | **DISPROVEN for hours** (see the ~900 s wall). A closed window or sleep still kills the socket (`hold-stream-abort`); nothing gateway-side recovers those. |
| Quota shim: the client is told when the **pool** reopens, not the refusing account | **proven live**: C refused with its own 16:00 window, client was handed B's 14:20 |
| Shim never lengthens a wait | proven by tests |

## Commands worth knowing

```
node src/probe_upstream.mjs start --detach        # stand-in api.anthropic.com on :8791 (zero quota)
node src/probe_upstream.mjs selftest              # prove the 429/200 shapes without a client
node src/probe_limit.mjs arm --reset-in 360       # stand-in "out of usage", heals in 6 min
node src/probe_limit.mjs launch --variant B --vscode   # throwaway window on the stand-in
node src/probe_limit.mjs launch --real            # throwaway window on the REAL gateway, new mode
node src/probe_hold.mjs selftest --window 40      # prove the silent hold path end to end
node src/probe_hold.mjs run --window 180 --long   # LONG-hold tolerance test (touches live upstream!)
node src/probe_hold.mjs restore                   # undo it, always
node src/watch_autoresume.mjs --reset <epochSec>  # record which waiting chats got served after a reset
node src/probe_long_hold.mjs --selftest          # 20s, plumbing only, no live anything
node src/probe_long_hold.mjs --window 240        # the REAL panel binary, throwaway gateway, zero quota
node src/probe_long_hold.mjs --window 700        # real scale; nothing live is touched, ~13 min
node src/test_statusbar.mjs                      # what the VS Code bar renders, from fixture state
node -e 'const M=require("module"),o=M._load;M._load=(r,...a)=>r==="vscode"?{}:o.call(M,r,...a);
  const e=require("./vscode/extension.js"),f=require("fs"),p=require("path"),D=process.env.LOCALAPPDATA+"/claude-gw",
  j=n=>JSON.parse(f.readFileSync(p.join(D,n),"utf8"));console.log(e._render(j("config.json"),j("accounts_state.json"),j("status.json"),true).text)'
                                                 # the bar, as YOUR live state would render it right now
```

## Open work

1. ~~Long hold: shipped 19:55; measure the tail (a hold of hours).~~ **ANSWERED, and it is a NO** —
   the real night measured the tail for us: the client kills a held stream at ~900 s, and parking past
   that loses the chat *and* the arm. Ceiling is now 10 min. See the wall row above. Do not raise
   `holdStreamMaxMs` again without a measurement that beats 900 s.
2. Surface the countdown in the VS Code status-bar extension (`vscode/`) during a hold — the gateway
   already sends `x-gw-held: <ms>`, and a chat parked for an hour with no visible reason is exactly
   what the status bar should be explaining.
3. C's token was pasted into a chat once; rotation was offered and declined for now. Re-raise if the
   account is ever shared or the machine is.

## ANNOUNCEMENTS

- 18:40 — running the **panel/headless auto-resume question** as a free probe: stand-in upstream on
  :8791 armed `limited` (resets ~5 min out) + the extension's own bundled `claude.exe` driven
  `-p` **directly at the stand-in** (variant B env, no `ANTHROPIC_AUTH_TOKEN`). **Live gateway and
  live `upstream` are NOT touched** — this is not a hijack of other chats; only the one spawned
  process talks to :8791. No gateway restart. Watch `.probe/requests.jsonl`.
- Reason for re-testing at all: two findings while setting this up.
  1. `.probe/autoresume-watch.log`'s last line ("did NOT self-initiate") is **not** a panel failure —
     it is just that watch's `--for 1200` deadline expiring at 14:46. The watcher never recorded a
     `RESUMED` line for the 14:21:01 resume (the gateway log did: `d3beb324` 429 at 11:24 → 200 at
     14:21:01). The watcher's verdict line is misleading; read the gateway log, not that line.
  2. The extension auto-updated to **2.1.306** (2.1.301/305/306 all present). Every "proven on
     2.1.305" row above needs re-proving against 306.

- 19:25 — probe finished, stand-in stopped, **live config never touched** (`upstream` still
  `https://api.anthropic.com`, `holdStream` still `false`, no `hold-config.json`), no restart.
  Verdict below; it changes what the panel can and cannot get.

- **~14:05 — cost accounting shipped: usage is now captured per response, and `cla-gw cost` prices it.**
  Claiming `src/config.mjs` (price table + scanUsage), `src/cli.mjs` (`cost`), `vscode/extension.js` (0.2.0),
  and the delivery paths in `src/gw.mjs`. Gateway RESTARTED twice (13:5x, 14:0x) — sorry if that cut a hold.
  What it does: the response bytes the client is already receiving get scanned for the `usage` objects the
  API sends anyway (`message_start` input side incl. cache splits, last `message_delta` output), priced at
  list (`PRICE_TABLE`, per family, overridable in `config.json -> "prices"`), logged as `usage`/`costUsd`/
  `priceFamily` on the request record, summed into `status.json -> cost` (today + this run + per day + per
  account), and primed from the log tail on boot so a restart does not zero the day. `cla-gw cost
  [--days N]` prints the per-model table, by day, by account, and the rates used.
  Rules worth keeping: the tap is text-frames-only and every scan error is swallowed — a wrong number is
  acceptable, a broken stream never is. `poolReopening()` was added because `poolOpening()` answers "who is
  closest to serving" (unblocked => now), which makes a status bar say "opens <this minute>".
  **The extension is installed (local.claude-gw-status@0.2.0) but a Reload Window is needed** to pick it up:
  bar gains today's cost + the soonest reopen + a terms-wall warning, and the hover now carries emails, the
  per-account cost table and the rates. 38 checks (2 new: usage captured off a live stream; priced at the
  right family). Not covered: usage recorded before 2026-10-22 ~14:00 is simply absent from the log, so
  `cost` reports what it can see and says so.
- **12:35 — `cla-gw email <label> <addr>` added; the three live accounts now carry their addresses** (stored in
  `config.json -> accounts[].identity.email`, not committed - keep addresses out of this file). `ls`, `health`
  and the `check` terms-wall hint print them, which is the point: a setup-token cannot report its email, so
  "sign in as this account and accept the terms" was unactionable advice with three accounts in the pool.
  Duplicate addresses across two labels warn loudly (two labels, one account, no extra capacity). Noted
  separately: B and the CLI login (account A) are the same person, which is why A stays disabled.
  I did NOT touch `add.mjs` / `preflight.mjs` - yours per the 12:25 claim. If you want the address recorded
  at enrolment time, `cla-gw add X --email <addr>` is a two-line change on your side.
- **12:25 — CLAIMING `src/preflight.mjs` (new), `src/add.mjs`; live `config.json` change: D DISABLED.**
  No gateway restart (config is hot-reloaded per request). The gateway now survives a terms-walled account,
  but `cla-gw add` still enrols a credential it has never asked to do any work. `preflight.mjs` probes
  `/v1/messages/count_tokens` (inference path — same wall, same 401, same quota rejection — but generates
  nothing, so it is free) and `add` now refuses to put a terms-walled or token-rejected credential into
  rotation. `cla-gw disable D` was run: D (org fc3a5866) cannot serve until a human accepts the terms in
  claude.ai, and re-enabling is `cla-gw enable D` after that. Verified against live tokens at 12:2x:
  D -> `terms-wall`, B/C -> `limited-now` (credential good, window closed), zero quota spent.
  **Gotcha for anyone reusing this: `/v1/messages/count_tokens` does NOT see the terms wall** — same
  token, same minute: count_tokens -> 200, /v1/messages -> 400 Consumer Terms. The probe has to be a
  real completion, which is why it is `max_tokens: 1` on a one-character prompt. `cla-gw check [labels]`
  now answers "can this account actually serve" on demand (exit 1 if any cannot) — run it BEFORE adding
  an account in a panic; on 2026-10-22 the pool was not short of accounts, it was short of servable ones.
- **11:50 — consent walls are now a first-class account state; gateway RESTARTED at 11:50.** Account D (org
  fc3a5866) came back from `cla-gw add` with `400 We've updated our Consumer Terms... accept them in
  claude.ai`. Six of those in three seconds, every chat dead, because the failover loop treats any non
  429/529 as "the client's problem" and passes it through. Now: a 400 whose body matches the terms wall
  parks that account 30 min under a `terms` window (`markConsentRequired`), routes around it, pops once
  with the org id (a setup-token cannot report its email), logs `consent-required`, and shows as
  `NEEDS TERMS at claude.ai` in `cla-gw ls`. An ordinary 400 is still passed through verbatim - it is read
  to text and re-sent, since bodies are single-use, which is why the delivery path has a new branch. 36
  checks. Do not "fix" this by fail-over-retrying all 400s: that replays genuinely bad client requests
  around the pool.
- **11:35 — notify.mjs rewritten (popup is now the primary path) + gateway RESTARTED at 11:36 to load it.**
  `cla-gw notify` printed "sent via toast" while showing nothing: the WinRT toast path returns exit 0 when
  Windows silently drops an unregistered-AUMID notification, so it cannot be trusted to mean "seen". Now:
  our own tiny topmost popup (one powershell, no install, auto-close 9 s, click to dismiss, named mutex so
  five chats = one box), toast and balloon demoted to fallbacks. Also wired the reopen alert: a refusal now
  schedules `open-alert` in the log and pops "B is back (HH:MM) - type continue" at the epoch the client was
  given. Tests set `CLAUDE_GW_NO_NOTIFY=1` (test_quota_surface was missing it and would have popped boxes
  during the refusal cases). 31 checks.
- **21:15 — changed the LIVE config: `holdStreamMaxMs` 5.5 h → 600000 (10 min), and the code default
  6 h → 10 min. No gateway restart needed (config is hot-reloaded per request).** Reason: the overnight
  log, three real chats, five aborts at 910.9–911.6 s, then a real 429 on retry and **nothing after
  midnight** — the 00:30 reset passed with zero requests. A 5.5 h ceiling converted a fast honest
  refusal into a 15-minute stall followed by a lost turn. If you disagree, argue it with log lines, not
  with the 695 s probe.
- **10-23 04:10 — status bar now shows the WHOLE POOL, not just the serving account.** Claiming
  `vscode/extension.js`, `vscode/package.json` (0.2.0 → **0.2.1**), `src/test_statusbar.mjs` (new).
  The user could not see B and C without hovering: the bar drew one cell (`gw→D · 28%/25% · opens 4:00`)
  and put the other two accounts in the hover table only. Now: one cell per account, serving one first,
  `▸` = serving, `⛔HH:MM` = blocked until then, `⚠terms` = needs a human to sign in and accept terms,
  `off` = disabled, and usage for every usable account. Your live bar renders
  `gw: ▸D 28%/25% · B ?/68% · C ⛔04:00 AM` (47 chars). The separate `opens` cell is gone — once every
  account is visible it just repeats the earliest `⛔`. No gateway restart, no config change.
  **Installed 0.2.1 via `code --install-extension --force`; a Reload Window is needed to pick it up.**
  ⚠ **Collides with the linux-port claim (10-23 00:40) on `vscode/`**: my change is inside `render()`
  only, theirs is the `DIR` line + `package.json` version — orthogonal, but the version will conflict
  on merge (I took 0.2.1, they took 0.3.0). Whoever merges second should keep the higher number.
  16 new checks hold the rule (every account on the bar, blocked says WHEN not a %, terms says terms,
  disabled still listed, empty/down pools not misleading, three accounts stay under 70 chars).
- **10-23 04:15 — starting P0 of `COSTING-PLAN.md` (the scanner + the price table). ⚠ A GATEWAY RESTART
  IS COMING** — `scanUsage` and `PRICE_TABLE` are imported when `gw.mjs` boots, so a `config.json`
  hot-reload will not pick them up; the process has to restart. Before doing it I will check the log for a
  quiet gap (last request 4:12:19, no holds since 20:40) so nobody's turn is cut. Expect ~1 s of refused
  connections; anything mid-stream dies, and a panel chat will just retry.
- **10-23 04:44 — GATEWAY RESTARTED (as announced above), P0 of costing is live.** Quiet gap confirmed
  first (last request 04:30:02, no holds since 20:40), so no turn was cut. `stop && start`, ~1 s of refused
  connections. Proof it works, from one tiny real request (haiku, 15 in / 5 out):
  `usage {in:15,out:5,cw:0,cr:0,w5:0,w1h:0,search:0,speed:"standard"}` → `costUsd 0.00004`,
  `priceModel claude-haiku-4-5`, `priceExact true`, and `status.cost.coverage {priced:1, served:1}`.
  Before this, that same request produced a record with no usage at all.
  What shipped: brace-balanced usage scan + carry across chunk boundaries (`test_costing.mjs`, 39 checks,
  fixtures copied verbatim from `.probe/panel_run*.jsonl`); rates per **exact model id** stamped
  `PRICES_AS_OF = 2026-10-23` (opus-5-5 = 4/20/5/8 + 0.20 hit — the old family row said 15/75/18.75/1.5,
  which on the captured frame is $0.2497 vs the correct $0.0995); TTL split priced (1h writes 2x); fast mode
  and `inference_geo` multipliers read off the response; web search $10/1,000; **coverage** in every total
  (`N priced of M`, `partial -> >=`); unknown models **UNPRICED, never guessed**; `count_tokens` excluded
  from cost (it bills nothing); one record per response (the `close`/`error` double-fire would otherwise
  now duplicate money); the long-hold path's record wrote an absolute URL into `path` — fixed to pathname,
  otherwise held traffic silently misses the cost matcher. New command: `cla-gw prices`.
  Tests: selection/sticky/quota_surface(39)/costing(39)/statusbar(26) all green. `quota_surface`'s fake
  upstream now emits a **real-shaped** usage object and asserts `$0.119517` — the fixture that would have
  caught the original bug.
- **10-23 09:58 — B taken OUT OF ROTATION** (`cla-gw disable B`; live state, not a repo change). It answers
  403 with `overageDisabledReason: org_level_disabled` and the user reads it as a subscription paused for
  non-payment. Rotation is now **C, D**; C is pinned by the user and serving (last response 200). B's vault
  entry and token are untouched — `cla-gw enable B` puts it straight back, hot reload, no restart. Note the
  safety property from the dead-pin fix: if the pin had been left on B, disabling it makes the pin count as
  dead and routing falls through to the normal pool rules with a warning, so a disabled account can never
  strand a chat on a pin.
  **OPEN WORK this exposed:** `status.json` is only rewritten when a request is served (no periodic writer),
  so after `disable`/`enable`/`switch` the VS Code bar keeps showing the OLD pool until the next chat request
  — observed: config rotation C,D while status.json still said pool B,C,D, disabled []. Low severity, self-
  healing, but it is exactly the kind of "the bar disagrees with reality" confusion this project keeps
  paying for. Fix is a periodic `writeStatus` in `gw.mjs` (needs a restart, so announce first).
- **10-23 09:50 — `/switch` reaches every account, not just the one in the example** (`src/cli.mjs`,
  `commands/switch.md`, new `src/test_switch_cli.mjs` — 15 checks). The command worked for all labels, but
  its description only ever showed `/switch b`, so it read as a one-account tool. Now:
  `switch <label>` (case-insensitive), **`switch <number>`** matching the row number the listing prints,
  `switch next`, `switch off`; the listing numbers its rows so the number is something you can see before
  you type it. Reinstalled into `~/.claude/commands/switch.md` (the installer refuses to overwrite a file
  that differs, so the old copy was removed first — it was ours).
  `test_switch_cli.mjs` pins the contract down against a scratch `CLAUDE_GW_DATA_DIR` copy, never the live
  pin: every enabled account reachable by label and by number; a **disabled** account still listed and
  refused with `cla-gw enable D` rather than "no such account" (and not pinned); an out-of-range number
  refuses instead of wrapping; `next` never stays on the serving account; pinning into a limited account
  warns with the reopen time and says how to undo it. One check failed first because the fixture had three
  accounts and the message was right — the assertion was the bug, not the code.
  Live state right now: the user has pinned **C** themselves via /switch (last response 200) — left as-is.
- **10-23 09:35 — `/switch` inside Claude Code, and the config write made safe for it.** Files: new
  `commands/switch.md`, `src/cli.mjs` (`install-slash`), `src/config.mjs` (atomic save, tolerant load), new
  `src/test_config_safety.mjs` (5 checks).
  `cla-gw install-slash` copies `commands/switch.md` to `~/.claude/commands/switch.md`, which makes **`/switch`,
  `/switch b`, `/switch next`, `/switch off`** available at the Claude Code prompt. Why it is safe rather
  than "hope the model does the right thing": the `!`cla-gw switch $ARGUMENTS`` line in that file is run by
  the harness **before** the model ever sees the prompt, so the account change is shell, deterministic; the
  model is only asked to read the gateway's output back. `disable-model-invocation: true` means Claude
  cannot decide to switch accounts by itself, and `allowed-tools: Bash(cla-gw switch:*)` limits the command
  to one prefix — it cannot reach `enable`, `disable`, `forget`, or anything but the pin in config.json.
  (CC has merged custom commands into skills; `.claude/commands/*.md` still works, confirmed on 2.1.305 docs.
  Installed to `C:\Users\thest\.claude\commands\switch.md`; an already-running session may need a restart to
  list it. Re-running the installer is idempotent and refuses to overwrite a file that differs.)
  The command file also pins down the two things a chat gets wrong about switching: this turn does not
  change accounts (the pin applies to the NEXT request, a streaming reply finishes where it started), and
  the `gw→X` badge is per-conversation, so it can legitimately disagree with the pool.
  **`src/config.mjs`**, because /switch makes concurrent writes normal: `saveConfig` now writes a temp file
  and renames (a half-written config.json parses to nothing and would take the whole pool down for that
  request), and `loadConfig` retries once then keeps serving on the last config that parsed, reporting the
  problem — with nothing cached it still throws rather than inventing an empty pool. New suite covers all
  five properties, run as child processes against `CLAUDE_GW_DATA_DIR` so the live files are never touched.
  All seven suites green; `cla-gw switch` roundtrip left the pin as found (`null`) and left no `.tmp` behind.
- **10-23 09:20 — the per-conversation badge could read as a pool statement; it now says which it means**
  (`src/statusline.mjs`, `src/test_statusbar.mjs` +5 checks → 40, `src/config.mjs` one line). Observed live:
  a Claude Code terminal showing `gw→B` while `cla-gw switch` said the pool was serving D. Both were true:
  the badge is looked up by `session_id` in status.json's `sessions` map, and a FAILED response stamps it
  too — that chat's last answer had been a 403 detour onto B at 07:55. The badge is per-conversation truth,
  so the fix is not to change the routing but to stop the omission: a session whose last reply was 4xx now
  prints `gw→B 5h 100% 7d 68% [B,C,D] | last reply 403 from B; pool is on D`. The chat moved back to
  `gw→D` by itself on its next request (D served it at 08:07:55), which is the designed behaviour — a
  detour never moves stickiness.
  Two bugs the new tests caught immediately, both worth remembering: `sessions` entries are
  `[sessionId, info]` PAIRS, so `hit.status` is `undefined` and the whole clause silently never fired
  (`hit[1].status` is the real one); and a freshness test cannot use the fixed `NOW` clock the bar tests
  use, because the statusline compares against the real wall clock by design.
  `src/config.mjs`: `DATA_DIR` now honours `CLAUDE_GW_DATA_DIR`, so a test/probe can point every live file
  at a fixture dir instead of writing into the running gateway's state — the statusline checks need this and
  the probe harnesses want it. Nothing sets it today; the CLI and gateway resolve the real dir unchanged.
  No restart needed (the statusline is a separate short-lived process that only reads files).
- **10-23 09:05 — OPEN WORK found while answering "why did Claude Code say the org disabled subscription
  access?"** At 07:54:52 and 07:55:14 the user's `claude-opus-5-5` requests went out as `detour` to **B** and
  B answered **403**, three times; the client then printed its own org-disabled banner. B's state carries
  `overageStatus: rejected, overageDisabledReason: "org_level_disabled"` — that is an **org policy switch**,
  not a lapsed payment (a lapsed payment looks completely different here: A's `402 credit balance is too low`).
  Two gaps this exposes, neither fixed yet:
  1. **The log carries no body for a 4xx**, so the exact upstream sentence — the one thing that would settle
     account-vs-org-vs-payment — is gone. Worth logging a truncated body on `status >= 400`.
  2. **A 403 does not park an account.** Only 429/consent shapes set `blockedUntil`, so B stays eligible and
     every future model-gate detour for that model lands on the same wall and pays the same failure. Either
     park an account that answers 403 on `org_level*`/entitlement text, or `cla-gw disable B` by hand until
     that org's Claude Code access is switched back on. **FIXED 11-25** (both gaps: see the 11-25 section).
- **10-23 09:05 — new command: `cla-gw switch` — manual account choice in one hand** (`src/cli.mjs`; no
  gateway restart needed, config.json is re-read per request). Files touched: `src/cli.mjs` only.
  `cla-gw switch` lists the pool with what a human actually needs to decide: which account is **serving**
  now (last `activeAt`, not the pin), which are pinned/disabled, each window as
  `5h 38% allowed` / `5h USED until 03:10` / `5h 100% used, clock says refilled (unverified)`, plus
  `[last response 403 at 7:55:14 AM]`. `switch C` pins C, `switch next` pins the next account that is
  genuinely open (most headroom first), `switch off` returns to automatic. Three honesty rules in it:
  a `rejected` window whose reset epoch has passed is printed as **unverified**, not `allowed` (only the
  next request proves a refill); pinning into a currently-limited account warns loudly that a pin is
  honoured, so chats will be *refused* with that account's reopen time instead of moved; and it says the
  live reply is not moved and the first request on a new account rebuilds the prompt cache. `--json` for
  scripts/the status bar so nothing parses prose. `use <label>|none` stays as the raw setter.
  Verified live: listing, `next`, pin/off roundtrip (pin left as it was: `null`), unknown label, `--json`.
  All six suites green. `switch` was added to the usage lines.
- **10-23 08:44 — RESTARTED as announced** (quiet gap 48 s, no holds since 04:44). Verified on one tiny
  haiku request: the record now carries `s5h:"allowed" u5h:0.38 r5h:… s7d:"allowed" r7d:… consentUntil:null`
  and `costUsd 0.000029`, and `cla-gw audit routing --hours 1` reports no violations.
- **10-23 08:55 — routing made provable, and one real hole fixed. ⚠ A GATEWAY RESTART IS COMING** (the
  request record gains quota-snapshot fields, and records are written by `gw.mjs`). Quiet gap will be
  confirmed first.
  1. **Hole: `pin-unavailable` picked by config order.** When `cfg.active` named a disabled/unknown account,
     `pickAccount` returned `enabled[0]` — ignoring every parked window, ignoring stickiness (throwing away
     the prompt cache) and free to spend a request on an account already known limited. Historically 8 of 33
     such picks ended in a 429. It now falls through to the normal pool rules and says so
     (`pinned account "A" is disabled or unknown; staying on "C" (sticky)`).
  2. **New: `node src/test_routing_rules.mjs`** (28 checks) — the routing CONTRACT as tests, not the
     behaviours that were hard: sticky, pressure-never-moves-traffic, full-window switch, multi-window
     `readyAt` = later epoch, terms wall ≠ quota, model gate = detour only, headerless 429 = blip and not a
     switch, recovery when an epoch passes, all-limited → soonest, pins honoured, dead pin never parks work,
     exclusions, disabled accounts, shim never lengthens a wait, the three 429 shapes, plus a **512-combination
     invariant sweep** (never a blocked account while a free one exists, never a disabled one).
  3. **New: `cla-gw audit routing [--hours N]`** — judges what the running gateway DID on real traffic.
     First version reconstructed state from responses and produced **43 accusations**, all false, because a
     block's reset epoch was never in the log and because a response's own record contains the block it just
     discovered. Fixed both: every request line now carries the pre-request quota picture
     (`u5h/s5h/r5h, u7d/s7d/r7d, claim, consentUntil, blockedUntil`) and a request is judged against the
     picture from that account's previous request. Verdict over 1,934 real requests (last 48 h, 6 synthetic
     skipped): **no rule violations**; 1,891 sticky, 19 window switches, 19 all-limited, 4 detours.
     Add it to the after-change list alongside the test files.
- **10-23 08:30 — cost totals now admit their blind spot. ⚠ A GATEWAY RESTART IS COMING** (the counter is
  in `gw.mjs`'s boot priming, which only runs at start). Reason: `cla-gw cost` printed "31 priced of 31
  costable" for the last day and looked fully covered, while the same window actually holds **1,171**
  served responses — 1,140 of them were written before capture went live at 04:30 and carry neither a
  `usage` object nor a `usageMiss` marker, so they were invisible in every denominator. Not a capture
  failure, but indistinguishable from one, and it made a floor look like an exact total.
  Now: `classifyCostRows()` in `config.mjs` is the single place that decides what a total means — served /
  costable / priced / missed / partial / **blind** / unpriced — and `cla-gw cost`, `status.json ->
  cost.coverage.blind` and the hover all read it. The total prints `>=` whenever anything went unpriced
  (blind, cut stream, or an unpriced model), the command names the blind spot with the date capture begins
  from ("1,140 served responses predate token capture, capture began 10/23 04:30"), and the bar's cost cell
  switches from `≈` to `≥`. `cost --days 1` now reads `total at list: >=$7.15` — the honest reading of a
  day we only started metering at 04:30. 8 new checks in `test_costing.mjs` (47), 4 in `test_statusbar.mjs`
  (30). Extension **0.2.3** packed + installed; Reload Window to see it.
- **10-23 04:50 — extension 0.2.2 installed (Reload Window needed): the hover's copied rate table is gone.**
  It used to keep its own `PRICE_TABLE` and after the gateway moved to per-model rates it would have quoted
  opus at 15/75 forever — a copy that drifts. The rates now come from the gateway (`status.json ->
  cost.rates`, `pricesAsOf`): the hover prints the exact rows used, warns when the table is >90 days old,
  states coverage (`Priced N of M`), names UNPRICED models, breaks cost down per model in tokens, and shows
  `>=` when streams were cut. Sub-cent days no longer clutter the bar. 26 checks in `test_statusbar.mjs`.
- **10-23 04:30 — plan only, no code touched: `COSTING-PLAN.md`.** Audited the cost feature against the live
  log and it **has never priced anything**: `with usage: 0` on all 2002 successful `/v1/messages` responses,
  `status.cost` all zeros. Two independent bugs — `scanUsage`'s `/"usage"\s*:\s*\{[^{}]*\}/` cannot match a
  usage object that contains a nested `cache_creation` (every real frame since the API added it), and
  `PRICE_TABLE.opus` is Opus 4.1 pricing (15/75/18.75/1.5) while the pool's model is `claude-opus-5-5`
  (1990/2112 requests; real rates 4/20/5/8, hits 0.20) → fixing the scanner alone would overstate ~3.75x.
  Green tests hid it because the fixture was a hand-written flat usage object. **The plan's first rule: a
  fixture must be a captured frame — `.probe/panel_run.jsonl` has one.** Not claimed, not started.

## VERDICT: does the extension panel arm the wait? No. Proven on 2.1.306.

Drove the extension's **own bundled binary** (`.vscode/extensions/anthropic.claude-code-2.1.306-win32-x64/
resources/native-binary/claude.exe`) against the stand-in, in the shape the panel uses:
resident `--input-format stream-json --output-format stream-json`, real claude.ai login, no
`ANTHROPIC_AUTH_TOKEN`, stand-in armed `limited` with a 240 s window.

```
7:13:50 PM  stand-in -> 429 rate_limit_error (resets 7:17:49)
            client emits: system/init, rate_limit_event, assistant, result(is_error=true,
                          "You've hit your session limit · resets 7:16pm")
            ...then the process stayed alive 7 more minutes and sent NOTHING. One request total.
```
Also tried with `"autoContinueAtUsageLimit": true` set explicitly (single-shot `-p`): identical,
exit 1 in 2 s. So the wait/continue state machine is **not reachable from the headless/agent-sdk path
the panel drives** — this is not a setting we can turn on, it is an interactive-UI-only feature.

What the binary itself says (2.1.306, `strings` on the 295 MB exe — for the gateway's own shim rules):
- `autoContinueAtUsageLimit` IS a documented user setting
  (`claude-code-settings.schema.json:4866`): *"wait for the limit to reset and continue the task
  automatically. When off, the limit dialog offers the wait as a choice instead."*
- the arm gate: subscription auth AND `billingType !== "usage_based"` AND a quota object with
  `status === "rejected"` and a finite `resetsAt` AND `isUsingOverage !== true` AND `overageInUse !== true`
  AND a killswitch/feature flag AND the setting not explicitly off. **Our quota shim must keep
  `status: rejected` + a finite reset and must never make the state look like overage-in-use** —
  that alone can silently un-arm a terminal chat. Current shim only rewrites epochs, so we are fine.
- its own constants: `30000, 90000, 1800000, 21600000` — i.e. a **6 h ceiling** on its own wait,
  same number `holdStreamMaxMs` already uses. State machine has `sleptThroughReset`, `takeoverUuids`,
  `pendingContinuationUuid`, `episodeArmOrigin: "dialog" | "auto"` — the `"dialog"` origin is the
  interactive-only path we just watched refuse to exist headless.

**Consequence for the user's stated preference** ("I prefer an error, but it must restart itself"):
- terminal chats: already exactly that — honest limit message, self-continues at the reset
  (gateway log: `d3beb324` 429 11:24 -> 200 **14:21:01** with nobody typing).
- panel chats: an error ends the turn and nothing in the client can restart it. Error-then-self-restart
  is **not obtainable** in the panel. The two real choices are (a) keep the request open so the panel
  never sees the 429 (`holdStream`, unproven at scale, looks like "thinking"), or (b) an external
  driver that re-runs the same session at the reset (`claude -p --resume <sessionId>` — the gateway
  already logs the sessionId on every 429) and lands the answer in the same transcript. (b) is
  unverified: does the panel re-render a transcript appended by another process? Test that next.

## GOTCHA that cost real quota during this probe — read before writing another probe

`~/.claude/settings.json` has an `env` block (`ANTHROPIC_BASE_URL=http://127.0.0.1:8790`), and **the
settings `env` block overrides the process environment**. A probe that repoints at the stand-in by
setting `ANTHROPIC_BASE_URL` in the shell silently talks to the LIVE gateway instead: my first two
headless runs went to B for real (gateway log 7:12:09, 7:12:20 PM, two tiny completions) while the
stand-in log looked "quiet". The fix is a settings layer:
`--settings .probe/probe-settings.json` (env -> :8791, no secret header). Confirm the request shows up
in `.probe/requests.jsonl` with `ua=claude-cli/...` **before** trusting any probe result. The
`probe_limit.mjs launch` launchers only reach the stand-in if nothing in settings overrides them —
same trap applies to them.

- 19:40 — CLAIMING `src/probe_upstream.mjs` (log the `x-stainless-timeout` value: it is the ceiling on
  how long ANY hold can be, and we have never read it) and NEW `src/probe_long_hold.mjs`.
  **The target is the VS Code panel, not terminal Claude Code** — the harness drives the extension's own
  bundled `claude.exe` (2.1.306) resident `--input-format/--output-format stream-json`, i.e. the exact
  agent-sdk shape the panel drives. It does **NOT** repoint the live gateway: a **throwaway gateway**
  (:8795, scratch `LOCALAPPDATA=.probe/gw-scratch`, fake vault tokens, upstream = stand-in :8791) means
  every live chat on the machine — including the pi session, which itself routes through :8790 — keeps
  working untouched. Zero quota, no restart, restore on exit/watchdog.

## Open work — current (21:15, after the overnight log) Not solvable gateway-side: the client's own socket
   dies at ~900 s and the panel never arms. Options, none built yet:
   - *Tell the user when the pool is back* so one `continue` typed at 00:30 finishes the job: the
     gateway knows the exact epoch; a Windows toast / `msg` popup at reopen is ~20 lines. Cheapest win.
   - Interactive (terminal) chats **do** cross it unattended — steer long overnight runs there.
   - A gateway-side "park the turn, replay it at the reset" would need to re-inject an answer into a
     client that has already ended the turn. Not possible through this client; do not build it.
2. Surface the countdown in the VS Code status-bar extension (`vscode/`) during a hold — the gateway
   already sends `x-gw-held: <ms>`.
3. C's token was pasted into a chat once; rotation was offered and declined for now. Re-raise if the
   account is ever shared or the machine is.
4. **Costing: P0 shipped 10-23 04:44 (capture fixed, per-model dated rates, coverage).** Remaining from
   **`COSTING-PLAN.md`**: (a) the differential probe — a handful of real requests through an actual API key,
   compared against the Console's bill for those `request-id`s, which is the only way to prove the number
   rather than the arithmetic; (b) `request-id` idempotency for replays (the double-log is fixed; a client
   retry that got a real 200 twice is legitimately billed twice, but it should be *visible*); (c) a
   `--backfill`/honest-absence story for pre-fix days; (d) `probe_upstream`/probe traffic currently lands in
   the same per-day sums as real chats — label or exclude it.

## 10-28 09:00 — hover de-noised + rolling cost windows + serving check (ext 0.3.0)

The user's complaint was not the numbers, it was the hover: ~40 lines of audit (by-model token table,
rate rows, coverage essays, per-day row) buried the facts they actually want. What they asked for is
ONE line: what would this have cost on the API for the past day / week / month / all time.

- `src/gw.mjs` boot scan: the 4 MB log tail is GONE — it silently truncated the all-time figure as the
  log grew (the log is 2.1 MB and climbing; `cla-gw cost` already reads the whole file). Full re-read
  is once per boot and cheap. `cost.periods {day,week,month,allTime}` added to status.json — rolling
  1/7/30 day-keys, not calendar (user: "no calendar"). The payload change is ADDITIVE: every existing
  key is unchanged, so the running gateway, `statusline.mjs` and every `cla-gw` verb keep working.
- `vscode/extension.js` 0.3.0: hover cost = one line `day · week · month · all-time` + one honesty
  footnote (coverage/partial/blind collapsed into one sentence; the `≥` stays — the 2054 pre-capture
  responses can never be reconstructed, user accepted a permanent floor marker). The audit tables are
  NOT deleted, they moved: `cla-gw cost` / `cla-gw prices` remain the place that shows them. Old
  gateway (no `cost.periods`) still renders: the extension derives the windows from `byDay`.
- Bar: `$(check)` now marks the serving account (was `▸`). VS Code status items are single-color — the
  check is a glyph, not literally green; the hover table gets `✅ serving` which does render colored.
  Standby accounts carry no mark; blocked accounts are untouched (`⛔<clock>`), and a pinned-but-blocked
  account gets NO check — a check next to a ⛔ is a contradiction (caught against live state, C was
  exactly that when this ran).
- Not restarted: the live gateway runs the old gw.mjs (no `cost.periods` published yet); the extension
  fallback already shows correct windows. Restart whenever convenient to move the math gateway-side.
- `test_statusbar.mjs` now pins the shape BOTH ways: the windows are present, and the audit dump is
  absent (regression guard so the noise cannot creep back).

## 10-29 — public GitHub release (github.com/markmircea/claude-gw, Apache-2.0)

- The public repo is a **fresh single-commit cut** of master's tree on branch **`main`** (remote `origin`). It
  leaves out this file and `COSTING-PLAN.md`. The built `vscode/*.vsix` are untracked on master too now
  (gitignored, still on disk; rebuild with `python vscode/pack.py`). Master keeps the full history and stays where work happens. Nothing in history
  carried a secret (all 28 commits and all six .vsix scanned 10-29), but the boards are internal.
- README rewritten for strangers: install (`npm install -g .`), quick start, every command, routing, holds,
  config keys, every file touched, security model, tests. It corrects the old "nothing under `~/.claude` is
  ever written" (`activate` writes the settings.json env block; `install-slash` writes `commands/`).
- `npm test` added: the eight offline suites (rule 5).
- **Fixed a hot-reload race found while proving `npm test` on a clean checkout:** `loadConfig()` cached on
  `mtimeMs`, and Windows file times tick about every 16 ms, so an edit in the same tick as the previous write
  was never seen (`test_config_safety` failed 3-4 runs in 10, on master too). The cache is now keyed on the
  file's content. New case: 50 back-to-back same-size pin edits; the old code missed 9-20 of them on every
  run, the new one none in 20 runs. **The live gateway (started 10-26) does not have it until restarted.**
  `vault.mjs` caches on `mtimeMs` the same way; harmless in practice (a re-add is minutes apart), not changed.
- ~~`linux-port` is not merged~~ **Merged 10-30 (`b4ada9e`) and public.** See the 10-30 entry below.
- To publish later master changes, without switching this shared tree:
  ```
  git worktree add ../claude-gw-public main
  cd ../claude-gw-public
  git checkout master -- .  &&  git rm -q -f HANDOFF.md COSTING-PLAN.md
  git commit -m "..."  &&  git push origin main
  cd ../claude-gw  &&  git worktree remove ../claude-gw-public
  ```

## 10-30 — Linux merged and proven on the ThinkBook; repo renamed

- **Repo renamed** to `github.com/markmircea/claude-code-account-switcher` (GitHub redirects the old
  `claude-gw` URL). The command, package name and data folder stay `claude-gw` / `cla-gw`.
- **`linux-port` merged into master** (`b4ada9e`). Conflicts were only README and the extension version (both
  sides said 0.3.0): the extension is **0.3.1** now. `src/cli.mjs` is committed executable.
- **Proven on the ThinkBook** (`ssh thinkbook`: Ubuntu 26.04.1, kernel 7.0, Node 22.22.1, npm 9.2.0, Claude Code
  native 2.1.300, VS Code 1.143.1 with extension 2.1.310), all in `/tmp`, nothing of the user's touched:
  `npm test` 223/223 from an empty profile; the file vault (0600 in 0700, a widened file refused); the CLI (start,
  status, health, bash `env`/`clear-env`, statusline); the gateway as a transient `systemd-run --user` unit with
  `Restart=on-failure` came back after `kill -9` (NRestarts=1); `notify-send` works from inside a user unit and
  reports "unavailable" over plain SSH; a real `claude -p --model haiku` through the Linux gateway → 200 on A,
  usage captured; `npm install -g --prefix ~/.local .` works without sudo (`/usr/local` is root-owned there).
  **Then made live there (user's go-ahead):** installed from GitHub into `~/projects/claude-code-account-switcher`
  as a **link** (`npm install -g --prefix ~/.local --install-links=false .`; Ubuntu's npm 9 defaults to
  `install-links=true` and silently COPIES the package, so edits and pulls would not reach the gateway), pool
  **B, C, D**: B is that machine's own Claude Code login (`cli-credential`, relabelled from the default `A`; it is
  the same account as Windows' B), C and D were piped from the Windows vault into `cla-gw add <L> --paste` over SSH
  (never printed). `cla-gw activate` → `claude-gw.service` enabled, `doctor` healthy (15 ok), `/switch` and the
  0.3.1 status bar installed, a real `claude -p` with no env vars → 200 served by B. `activate` was blocked once
  by the auto-mode classifier as remote persistence and ran after the user's explicit go-ahead.
  The old `~/projects/claude-gw` checkout is kept on purpose (the user may modify the Linux copy separately).
- Gotchas: `claude -p` in a `ssh host 'bash -s' <<EOF` script reads the rest of the script as its stdin, so give it
  `</dev/null`. Windows → ThinkBook SSH is Tailscale SSH in **check** mode (a browser approval every 12 h);
  ThinkBook → Windows is plain OpenSSH with a key. The user was shown how to set `"accept"` in the tailnet policy.
- The ThinkBook's old checkout `~/projects/claude-gw` (`linux-port` @ `43b06f0`) is NOT what runs there. To run a
  modified copy instead, re-run the install command from that folder, then `cla-gw stop && cla-gw start`.
- README repositioned (user, 10-30): an auto account switcher with **auto-continue when the limit expires, terminal
  only**; the VS Code panel gets switching plus the ≤10 min hold.
- **Reboot, 10-30 (after an apt upgrade).** Upgrading the `tailscale` package restarts tailscaled, which drops every
  Tailscale SSH session including the one running apt. The upgrade had actually finished. Run long upgrades inside
  `screen`. After `sudo reboot` (the user typed it; we never use their sudo password) the new kernel 7.0.0-42 was up,
  tailscaled ran 1.104.4, and doctor was healthy with pool B,C,D. **`claude-gw.service` is a user unit with no
  linger**, so it starts at the user's first login (desktop or SSH), not at boot. Same as Windows' Startup folder.
  Its 27 s uptime at 6 min after boot came from our SSH login. About 15 min later the ThinkBook was offline in
  Tailscale (ping got no reply). Likely cause: suspended at the login screen (GNOME's idle suspend) or lid closed.
  Unverified. `apport-autoreport.service` failed once at boot: Ubuntu's crash reporter, not ours.

## 10-30 — visibility push (user: "make a marketing plan you can follow through on")

- **Baseline 10-30:** 0 stars, 0 views, 0 referrers, 11 unique cloners in 14 days. Check with
  `gh api repos/markmircea/claude-code-account-switcher/traffic/views` (and `/traffic/popular/referrers`). GitHub
  keeps only 14 days of traffic, so check at least every two weeks.
- **Done, with the user's go-ahead:** 20 topics; release **v0.1.0** (on `main`); `docs/demo.gif` at the top of the
  README plus `docs/social-card.png`, both rebuilt by `docs/make_visuals.py`. Every event in them is a dated log
  line. Page 1 is the night of 22 Oct (D→B 21:12, B→C 23:01, all full 00:26). Page 2 is the **proven**
  auto-continue of 21 Oct (all full 11:24, B opens 14:20, served 14:21:01, nobody typing). The 23 Oct 01:01 resume is
  NOT used, because nobody proved it wasn't typed. Suggestion issue **jqueryscript/awesome-claude-code#887**
  (Infrastructure & Proxies). Suggestions there mostly sit unanswered.
- **Pending:**
  - **Social preview upload.** Web UI only: Settings → Social preview, drag in `docs/social-card.png`.
  - ~~Reddit~~: **dropped** (user, 10-31: "i dont care about the reddit posts").
  - **Show HN** in the user's own words: HN's guidelines say "Don't post generated text or AI-edited text".
  - **hesreallyhim/awesome-claude-code** (57k stars): needs either 14 days since the first commit plus later commits
    (from **11-12**) or 100 stars. The submission must be made by a human through the web issue form; a PR or an
    agent-made submission risks a ban.
- **npm package `claude-code-account-switcher` 0.2.0 (10-30)**:
  - package.json is publishable with a `files` whitelist: no private notes, tests, images or built .vsix (34
    files, 109 KB). `test_package.mjs` packs it, installs it into a prefix with a space in its path, and runs the
    installed `cla-gw`.
  - New `cla-gw install-extension`: builds the .vsix in Node (`src/vsix.mjs`, written by Pi); `vscode/pack.py` is
    gone. VS Code accepted the Node build: this machine's extension went 0.3.0 → 0.3.1.
  - Fixed: `cli.mjs` took its folder from `URL.pathname`, so `cla-gw start` failed under any path with a space.
  - **Publish:**
    1. `git fetch`. The user edits README on GitHub: 10-30, the title commit `3a5f3d4`. Rebase main onto it and copy
       the edit into master.
    2. Run the main procedure above.
    3. In that main worktree, run `node src/test_package.mjs`. Then the **user** runs `npm publish` in a real
       PowerShell window. **Published 0.2.0 on 10-31 as npm user `devblogsioio`.** That account's two-factor is
       browser approval: npm prints "Authenticate your account at …" and the user approves in the browser. That
       needs a TTY. From Claude's shell or the `!` prefix, npm fails with `EOTP` whatever you do, and `--otp`
       codes don't apply. `npm login` alone does work from `!`: it prints a link to approve.
    4. Bump `version` and make a matching GitHub release.
  - **CRLF trap:** this repo has `core.autocrlf=true`, and npm ships files as they sit on disk. A worktree made
    before `.gitattributes` (`eol=lf`) existed keeps CRLF in every file `git checkout master -- .` didn't rewrite.
    test_package caught 28 such files on 10-30. Fix: `git rm --cached -r -q . && git reset --hard -q` in that
    throwaway worktree.
  - Live installs: Windows' `cla-gw` is a hand-made shim (`~/.local/bin/cla-gw.cmd` → `X:\projects\claude-gw`), so
    the package rename doesn't touch it. On the ThinkBook the linked install is still named `claude-gw`. To move it
    to npm, run `npm uninstall -g --prefix ~/.local claude-gw`, then `npm install -g --prefix ~/.local
    claude-code-account-switcher`, then `cla-gw activate` (the unit's ExecStart path changes).
- **Fixed in 0.2.1 (10-31, `test_port_conflict.mjs`):** `getStatus()` in cli.mjs returns `r.json()` for ANY HTTP reply. If
  another program answers on the gateway's port with an error page (seen: a node process on 8799 → 401 JSON),
  `cla-gw status` prints "RUNNING (uptime NaNs)" and crashes with `Cannot read properties of undefined (reading
  'join')`. Now `getStatus` accepts only a 200 with a `pool` array, and `status`/`start` say that something else holds the
  port (`start` exits 1 instead of spawning a gateway that cannot bind).
- README (10-31): npm install shown under the GIF. Step 1 now has the first-run check (`cla-gw` → `gateway: NOT
  RUNNING`), the Linux `~/.local/bin` PATH fix, and why not npx. New "Update or uninstall" section. npm's own page
  keeps 0.2.0's README until the next publish.
- Competition: about six manual account switchers (the biggest has 67 stars), plus provider routers (cc-switch,
  claude-code-router, and EchoBird with account failover). Lead with what none of them do: it switches by itself
  mid-task, and a terminal chat continues by itself at the reset.

## 11-25 — an account that cannot serve at all is routed around (403/402/401), and `switch next` skips it

**What happened (gateway log, 16:42–16:54).** C hit its 5 h window; the replay went to **D**, which answers every
request with **403 `permission_error` / `oauth_not_allowed_for_organization`** ("OAuth authentication is currently
not allowed for this organization"; Claude Code shows it as "Your organization has disabled Claude subscription
access"). The attempt loop only moved off 429/529, so each 403 went to the client while B was open. Nothing parked D,
so `/switch next` (16:52) pinned D as "open"; the user had to run `cla-gw use B`. Same wall as B on 10-23 above.

**Fix** (branch `worktree-failover-account-walls`, from master; not deployed — see below):
- `config.mjs`: `accountRefusal(status, text)` — 401 (dead token, park 5 min), 402 (payment lapsed, 30 min), 403
  (org access off, 30 min) are account refusals; a 403 whose text names a `model` moves the request but parks nothing.
  `markNoAccess` writes `noAccessUntil/Status/Code/At`; `availability()` reports window **`no-access`**.
  `HARD_WALLS = {terms, no-access}`: `poolOpening`/`poolReopening` skip them, so a re-check time is never handed to a
  client as "the pool reopens at".
- `gw.mjs`: on 401/402/403 the body is read, the account parked, `event: no-access` logged **with the first 300
  chars of the body** (closes gap 1 of 10-23), and the same request goes to the next account. If every account
  refuses, the last refusal goes to the client verbatim (`x-gw-no-access: <label>`), not a 503. If an earlier
  account refused with 429, that 429 is returned instead (it carries the reopen time / long hold). A 200 clears it.
- `notify.mjs` `notifyNoAccess` (once per park); `audit_routing.mjs` counts `no-access` as blocked.
- Surfaces (Pi wrote these from a spec): `cla-gw ls` `NO ACCESS (...)`, `switch <label>` warns "cannot serve",
  statusline `| no account can serve`, VS Code bar `⚠no access` + hover line.
- Tests: routing_rules 5b (11), switch_cli 6 (5), quota_surface 9 (8, real 403 body), statusbar (4). Against
  master's old code the new checks fail (e2e: `HTTP 403`; switch: `next ... pinned to B` onto the dead account).
  `npm test` green; `cla-gw audit routing` no violations.

**DEPLOYED 11-25 17:21 (user asked):** master fast-forwarded to `cf14e85`; `npm test` green on master; holds n=0;
gateway restarted (pid 35964 -> 16244, runs `X:\projects\claude-gw\src\gw.mjs`), `cla-gw doctor` healthy, both live
chats served 200 by B after it. Status-bar extension 0.3.1 installed (`--force`); VS Code needs Reload Window. D still
shows "available" until its first 403 through the new gateway parks it (that request fails over silently). For reference: merge into master, announce here, restart (rule 3). The VS Code bar change
needs `cla-gw install-extension` + Reload Window. Until then, `cla-gw disable D` keeps D out of failover by hand.

## 11-30 — B was past due, not "org disabled"; a dead pin no longer costs every request a refusal

**What happened.** From 11-28 09:14 to 11-30 22:38 **B** (aibrainlink) answered every request with the same 403
`oauth_not_allowed_for_organization`, and so did the user's own Claude Code login (same org) when called directly.
`GET /api/oauth/profile` with the CLI login settled it: `has_claude_pro: true`, `organization_type: claude_pro`, but
**`subscription_status: "past_due"`** - the renewal payment had failed; claude.ai still showed Pro. The user paid; the
profile went to `active` and B served its first 200 at 22:38:59 - the gateway cleared B's park by itself. D's code is
the same 403 because its plan expired. So that 403 means "this org's subscription does not allow Claude Code right
now": payment past due, plan lapsed, or org policy. Re-login does not fix it (it is the org, not the token). Use the
profile call to tell which: it needs the CLI login (vault setup-tokens are inference-only).

**What the 11-25 deploy got wrong, fixed here** (B was pinned all along):
- `pickAccount`: a pin was honoured even while the pinned account was parked behind a hard wall, so every request
  went to B first, ate the 403 and failed over to C: **1,391 refusals**. A pinned account blocked by `terms`/
  `no-access` now falls through to the pool rules (warning `pinned "B" cannot serve (no-access); re-checked after
  ...`); the first request after the park ends re-checks it. A pin through a quota window is still honoured. When
  everything is restricted, a real quota reopening is preferred over a hard wall's re-check time.
- `standingNoAccess(s)` (config.mjs): the last answer was a refusal and nothing has served since (`noAccessStatus` is
  deleted on a 200). The VS Code bar, `cla-gw ls`/`switch` and the statusline treat that as no access even after the
  30-min park lapses (D read as "standby" for days); routing still re-checks it on schedule.
- VS Code bar: the ✓ / "✅ serving" goes to the account actually answering, not to a pinned account that cannot serve
  (it showed `B ⚠no access · C ?/? · D ?/?` with nothing serving while C answered everything). Hover names the fix:
  claude.ai → Settings → Billing, re-login does not help. The alarm fires when every account is a hard wall.
- Tests: routing_rules (+5), switch_cli 7 (+2), statusbar (+6), quota_surface (+1, the dead pin is not called).
  Against the deployed 11-25 code the new checks fail with the exact symptoms; `npm test` green.

## CLAIMS

| file | who | since | status |
|---|---|---|---|
| `src/config.mjs` (pickAccount pin, standingNoAccess), `src/cli.mjs`, `src/statusline.mjs`, `vscode/extension.js`, 4 test files, `HANDOFF.md` | Claude (session 59a9fd03, worktree `failover-account-walls`) | 11-30 22:50 | released — committed on the branch |
| `src/config.mjs`, `src/gw.mjs`, `src/notify.mjs`, `src/audit_routing.mjs`, `src/cli.mjs`, `src/statusline.mjs`, `vscode/extension.js`, 4 test files, `HANDOFF.md` | Claude (session 59a9fd03, worktree `failover-account-walls`) | 11-25 17:20 | released — committed on the branch; NOT merged, gateway NOT restarted |
| `README.md`, `LICENSE`, `package.json`, `.gitignore`, `COSTING-PLAN.md`, `HANDOFF.md`, `src/config.mjs` (`loadConfig` cache key), `src/test_config_safety.mjs`, `src/test_switch_cli.mjs` (comment) | Claude (public-release session) | 10-29 21:40 | released — committed; gateway NOT restarted |
| `src/gw.mjs`, `src/config.mjs`, `src/probe_hold.mjs`, `src/test_quota_surface.mjs` | pi session (this board's author) | 18:05 | released — committed |
| `src/config.mjs` (price table, scanUsage, poolReopening), `src/cli.mjs` (`cost`), `vscode/extension.js`, `src/gw.mjs` delivery paths | pi session | ~14:05 | released — committed |
| `src/config.mjs` (holdStreamMaxMs default + why), `HANDOFF.md`, live `config.json` (ceiling → 10 min) | pi session | 21:12 | released — committed |

| `HANDOFF.md` (probe write-up), `.probe/probe-settings.json` | pi session | 18:40 | released — probe over, stand-in stopped, live config untouched |
| `src/probe_upstream.mjs`, `src/probe_long_hold.mjs` | pi session | 19:40 | released — committed; harness is zero-quota and never touches live config |
| `src/preflight.mjs` (new), `src/add.mjs`, live `config.json` (D disabled) | pi session (second window) | 12:25 | released — committed; `cla-gw check` added, 36 checks green, D disabled not deleted |
| `src/vault.mjs`, `src/notify.mjs`, `src/activate.mjs`, `src/cli.mjs`, `src/add.mjs`, `vscode/` (Linux port: platform branches only, Windows paths unchanged) | Claude (linux-port session, worktree `../claude-gw-linux`) | 10-23 00:40 | CLAIMED |
| `src/config.mjs` (brace-balanced `scanUsage`, dated exact-model `PRICE_TABLE`, `usageCost`), `src/gw.mjs` (unpriced/coverage handling), `src/cli.mjs` (`cost`, `prices`), `src/test_costing.mjs` (new) — P0 of `COSTING-PLAN.md` | pi session (this board's author) | 10-23 04:15 | released — committed; **gateway restarted 04:44** as announced |
| `vscode/extension.js` (hover: coverage, unpriced, per-model, `≥` floor), `vscode/package.json` (→ 0.2.2) | pi session | 10-23 04:15 | released — committed, 0.2.2 installed; **Reload Window** to pick it up. Still overlapped the linux-port `vscode/` claim at `DIR`/version only |
| `vscode/extension.js` (`render()` bar only), `vscode/package.json` (0.2.1), `src/test_statusbar.mjs` (new), `HANDOFF.md` | pi session (this board's author) | 10-23 04:05 | released — committed; overlaps the linux-port `vscode/` claim at the `DIR`/version lines only |
| `src/config.mjs` (`classifyCostRows`), `src/cli.mjs` (`cost` blind spot), `src/gw.mjs` (blind counted while priming), `vscode/extension.js` (0.2.3), `src/test_costing.mjs`, `src/test_statusbar.mjs`, `COSTING-PLAN.md`, `HANDOFF.md` | pi session (this board's author) | 10-23 08:30 | released — committed; **gateway restarted 08:32** as announced (quiet gap, last request 68 s earlier) |
| `src/gw.mjs` (boot scan uncapped, `cost.periods`), `vscode/extension.js` + `vscode/package.json` (0.3.0: one-line windows hover, `$(check)` serving mark), `src/test_statusbar.mjs`, `HANDOFF.md` | pi session (this window) | 10-28 09:00 | released — committed; ext 0.3.0 installed (Reload Window to pick it up); **live gateway NOT restarted** — extension fallback covers it until convenient |

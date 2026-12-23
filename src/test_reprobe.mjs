// Re-probing quota-parked accounts, end to end: a real gateway process against a fake upstream, in a THROWAWAY
// data dir. Nothing here touches your live config, state, log, vault or quota, and no real token is sent.
//
// The bug (12-23): a weekly window was reset early from the claude.ai portal, and the gateway kept the account
// parked until the old reset, because a parked account gets no traffic and so nothing could show the change.
// The fix under test: a parked account is asked again with one 1-token completion every `reprobeMs`, and
// `cla-gw check <label>` (POST /__gw/reprobe) does it on demand. What a probe learns is applied the same way a
// real response is; a still-full window stays parked, and a probe never makes the account the current one.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-gw-reprobe-'));
process.env.LOCALAPPDATA = SCRATCH; // config.mjs derives DATA_DIR from this at import time
process.env.CLAUDE_GW_NO_NOTIFY = '1';
delete process.env.CLAUDE_GW_DATA_DIR;
const { DATA_DIR, CONFIG_PATH, ACCOUNT_STATE_PATH, LOG_PATH, quotaParkedUntil, reprobeDue, REPROBE_DEFAULT_MS } =
  await import('./config.mjs');
const { vaultPut } = await import('./vault.mjs');

let fail = 0;
const ok = (n, c, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? `  - ${d}` : ''}`); if (!c) fail++; };

// ---- when is a re-probe due (pure) ----
{
  const now = Date.now(), MIN = 60_000, every = 15 * MIN;
  const weekly = (extra = {}) => ({ s7d: 'rejected', r7d: Math.ceil((now + 4 * 86400_000) / 1000),
    blockedUntil: now + 4 * 86400_000, parkReason: 'quota', lastSeen: now - 20 * MIN, ...extra });
  ok('due: parked on a full weekly window, not heard from for 20 min', reprobeDue(weekly(), every, now));
  ok('not due: heard from 5 min ago', !reprobeDue(weekly({ lastSeen: now - 5 * MIN }), every, now));
  ok('not due: probed 5 min ago with no answer', !reprobeDue(weekly({ reprobeAt: now - 5 * MIN }), every, now));
  ok('not due: the park ends before the next check anyway',
     !reprobeDue({ s5h: 'rejected', r5h: Math.ceil((now + 10 * MIN) / 1000), lastSeen: now - 20 * MIN }, every, now));
  ok('not due: account not parked', !reprobeDue({ s5h: 'allowed', s7d: 'allowed', lastSeen: 0 }, every, now));
  ok('not due: never seen at all', !reprobeDue(undefined, every, now));
  ok('not due: a terms wall has its own re-check',
     !reprobeDue(weekly({ consentUntil: now + 30 * MIN }), every, now));
  ok('not due: a headerless blip clears by itself',
     !reprobeDue({ blockedUntil: now + 20 * MIN, parkReason: 'unspecified-429', lastSeen: now - 20 * MIN }, every, now));
  ok('not due: reprobeMs 0 turns it off', !reprobeDue(weekly(), 0, now));
  ok('a legacy quota park (blockedUntil only) counts as parked',
     quotaParkedUntil({ blockedUntil: now + 86400_000, parkReason: 'quota' }, now) === now + 86400_000);
  ok('default interval is 15 minutes', REPROBE_DEFAULT_MS === 15 * MIN);
}

// ---- end to end ----
const GW_PORT = 18796, UP_PORT = 18797, SECRET = 'reprobe-test-secret', REPROBE_MS = 600;
const epoch = (ms) => Math.ceil((Date.now() + ms) / 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAYS4 = 4 * 86400_000;

const healthy = () => ({ status: 200, headers: {
  'anthropic-ratelimit-unified-status': 'allowed',
  'anthropic-ratelimit-unified-5h-status': 'allowed', 'anthropic-ratelimit-unified-5h-utilization': '0.02',
  'anthropic-ratelimit-unified-7d-status': 'allowed', 'anthropic-ratelimit-unified-7d-utilization': '0.01',
  'anthropic-ratelimit-unified-7d-reset': String(epoch(7 * 86400_000)) } });
const full7d = (resetInMs) => ({ status: 429, headers: {
  'anthropic-ratelimit-unified-status': 'rejected',
  'anthropic-ratelimit-unified-5h-status': 'allowed', 'anthropic-ratelimit-unified-5h-utilization': '0.3',
  'anthropic-ratelimit-unified-7d-status': 'rejected', 'anthropic-ratelimit-unified-7d-utilization': '1.0',
  'anthropic-ratelimit-unified-7d-reset': String(epoch(resetInMs)),
  'anthropic-ratelimit-unified-reset': String(epoch(resetInMs)),
  'anthropic-ratelimit-unified-representative-claim': 'seven_day' } });
// A 429 whose headers say every window allows: a model gate, not a full account.
const modelGated = () => ({ status: 429, headers: {
  'anthropic-ratelimit-unified-status': 'allowed',
  'anthropic-ratelimit-unified-5h-status': 'allowed', 'anthropic-ratelimit-unified-5h-utilization': '0.02',
  'anthropic-ratelimit-unified-7d-status': 'allowed', 'anthropic-ratelimit-unified-7d-utilization': '0.01' } });

let plan = {};
let hits = [];   // { who, probe }
const fake = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const who = (req.headers.authorization || '').endsWith('fake-token-A') ? 'A' : 'B';
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* not JSON */ }
    hits.push({ who, probe: body.max_tokens === 1 });
    const p = plan[who];
    res.writeHead(p.status, { 'content-type': 'application/json', ...p.headers });
    res.end(JSON.stringify(p.status === 200
      ? { id: 'msg_test', type: 'message', role: 'assistant', content: [{ type: 'text', text: `SERVED_BY_${who}` }] }
      : { type: 'error', error: { type: 'rate_limit_error', message: 'Error' } }));
  });
});

let gw = null;
function cleanup() {
  try { gw?.kill(); } catch { /* gone */ }
  try { fake.closeAllConnections?.(); fake.close(); } catch { /* gone */ }
  try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch { /* best effort */ }
}
const watchdog = setTimeout(() => { console.log('WATCHDOG: no finish in 45s'); cleanup(); process.exit(1); }, 45000);

const state = () => { try { return JSON.parse(fs.readFileSync(ACCOUNT_STATE_PATH, 'utf8')); } catch { return {}; } };
const parked = (label) => quotaParkedUntil(state()[label]) > Date.now();
const current = () => Object.entries(state()).filter(([, a]) => a.activeAt)
  .sort((x, y) => y[1].activeAt - x[1].activeAt)[0]?.[0];
const logRows = () => fs.readFileSync(LOG_PATH, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
async function until(cond, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (cond()) return true;
  return cond();
}
async function send() {
  hits = [];
  const r = await fetch(`http://127.0.0.1:${GW_PORT}/v1/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: 'claude-haiku-4-5', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] }),
  });
  const j = await r.json().catch(() => ({}));
  await sleep(100);
  return { status: r.status, text: (j.content || []).map((x) => x.text || '').join(''),
           hits: hits.filter((h) => !h.probe).map((h) => h.who).join(',') };
}
async function reprobePost(labels) {
  const r = await fetch(`http://127.0.0.1:${GW_PORT}/__gw/reprobe`, {
    method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
    body: JSON.stringify({ labels }),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const setReprobeMs = (ms) => {
  const c = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  c.reprobeMs = ms;
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(c, null, 2));
};

try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({
    host: '127.0.0.1', port: GW_PORT, upstream: `http://127.0.0.1:${UP_PORT}`, secret: SECRET, active: null,
    reprobeMs: REPROBE_MS,
    accounts: [
      { label: 'A', kind: 'vault', vaultRef: 'A', enabled: true },
      { label: 'B', kind: 'vault', vaultRef: 'B', enabled: true },
    ],
  }, null, 2));
  vaultPut('A', 'fake-token-A');
  vaultPut('B', 'fake-token-B');
  // A hit its weekly window and is parked for four more days; B is the account in use.
  fs.writeFileSync(ACCOUNT_STATE_PATH, JSON.stringify({
    A: { s5h: 'allowed', s7d: 'rejected', u7d: 1, r7d: epoch(DAYS4), blockedUntil: Date.now() + DAYS4,
         parkReason: 'quota', claim: 'seven_day', lastSeen: Date.now() },
    B: { activeAt: Date.now() - 60_000, s5h: 'allowed', s7d: 'allowed', u5h: 0.2, u7d: 0.3 },
  }));

  await new Promise((r) => fake.listen(UP_PORT, '127.0.0.1', r));
  gw = spawn(process.execPath, [path.join(HERE, 'gw.mjs')], { env: process.env, stdio: 'ignore', windowsHide: true });
  let up = false;
  for (let i = 0; i < 50 && !up; i++) {
    await sleep(100);
    up = await fetch(`http://127.0.0.1:${GW_PORT}/__gw/health`).then((r) => r.ok, () => false);
  }
  if (!up) throw new Error('test gateway did not start');

  // 1. Still full: the timer asks A, A says 429 weekly, A stays parked and traffic stays on B.
  plan = { A: full7d(DAYS4), B: healthy() };
  hits = [];
  const asked = await until(() => hits.some((h) => h.who === 'A' && h.probe), 3000);
  ok('the timer re-probes a parked account by itself, with a 1-token request', asked,
     JSON.stringify(hits));
  await sleep(200);
  ok('...a window that is still full stays parked', parked('A'));
  let r = await send();
  ok('...and the chat keeps going to B', r.status === 200 && r.text === 'SERVED_BY_B' && r.hits === 'B',
     `${r.status} ${r.text} hits=${r.hits}`);
  ok('the probe is in the log as a reprobe, not as routed traffic', logRows().some((l) =>
    l.event === 'reprobe' && l.label === 'A' && l.status === 429 && l.reopened === false && !l.account));

  // 2. The weekly window is reset on the portal: within one interval A is back, with no chat sent to it.
  plan.A = healthy();
  const back = await until(() => !parked('A'), 3000);
  ok('portal reset: the next re-probe puts A back in the pool', back, JSON.stringify(state().A));
  ok('...logged as reopened', logRows().some((l) => l.event === 'reprobe' && l.label === 'A' && l.reopened === true));
  ok('...without making A the current account (a probe is not traffic)', current() === 'B', `current=${current()}`);

  // What the user sees: when B fills, the chat is served by A instead of failing on an all-full pool.
  plan.B = full7d(DAYS4);
  r = await send();
  ok('B fills: the chat is served by the reset account A', r.status === 200 && r.text === 'SERVED_BY_A',
     `${r.status} ${r.text} hits=${r.hits}`);

  // 3. reprobeMs 0 turns the timer off (hot-reloaded); `cla-gw check` still works on demand.
  setReprobeMs(0);
  await sleep(800);
  plan.A = full7d(DAYS4);
  let p = await reprobePost(['A']);
  const rowA = p.body?.results?.[0];
  ok('POST /__gw/reprobe: A full -> parked to its reset', p.status === 200 && rowA?.label === 'A' &&
     rowA.status === 429 && rowA.parkedUntil > Date.now() && rowA.reopened === false, JSON.stringify(p.body));
  plan.A = healthy();
  hits = [];
  await sleep(REPROBE_MS * 3);
  ok('with reprobeMs 0 the timer leaves a parked account alone', parked('A') && !hits.some((h) => h.probe),
     JSON.stringify(hits));
  // Not spawnSync: that would block this process, which is also the fake upstream the probe has to reach.
  const out = await new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(HERE, 'cli.mjs'), 'check', 'A'], { env: process.env, windowsHide: true });
    let stdout = '', stderr = '';
    c.stdout.on('data', (d) => { stdout += d; });
    c.stderr.on('data', (d) => { stderr += d; });
    const t = setTimeout(() => c.kill(), 20000);
    c.on('close', (status) => { clearTimeout(t); resolve({ status, stdout, stderr }); });
  });
  ok('cla-gw check A goes through the gateway and says A is back', out.status === 0 &&
     /through the running gateway/.test(out.stdout) && /back in the pool now/.test(out.stdout), out.stdout + out.stderr);
  ok('...and it really is: A no longer parked', !parked('A'), JSON.stringify(state().A));

  // 4. A 429 whose headers show every window open (a model gate) also ends a stale quota park.
  plan.A = full7d(DAYS4);
  await reprobePost(['A']);
  const reParked = parked('A');
  plan.A = modelGated();
  p = await reprobePost(['A']);
  ok('fresh headers with nothing rejected clear a stale quota park', reParked && !parked('A') &&
     p.body?.results?.[0]?.reopened === true, JSON.stringify(p.body));

  // 5. A 200 that carries no rate-limit headers still proves the account can serve: the park must not survive
  //    on the old `s7d: rejected` it could not refresh.
  plan.A = full7d(DAYS4);
  await reprobePost(['A']);
  const parkedAgain = parked('A');
  plan.A = { status: 200, headers: {} };
  p = await reprobePost(['A']);
  ok('a 200 with no rate-limit headers still ends the park', parkedAgain && !parked('A') &&
     p.body?.results?.[0]?.reopened === true, JSON.stringify(state().A));

  // 6. The endpoint is behind the local secret like the rest of /__gw/*.
  const anon = await fetch(`http://127.0.0.1:${GW_PORT}/__gw/reprobe`, { method: 'POST', body: '{}' });
  ok('POST /__gw/reprobe without the secret is refused', anon.status === 401, String(anon.status));
} catch (e) {
  ok('test ran to completion', false, e.stack || String(e));
} finally {
  clearTimeout(watchdog);
  cleanup();
}

console.log(fail ? `\n${fail} FAILED` : '\nall reprobe checks passed');
process.exit(fail ? 1 : 0);

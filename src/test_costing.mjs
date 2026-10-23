// Token capture and pricing for the cost feature.
//
// WHY THIS FILE EXISTS. The cost feature shipped green — 38 checks in test_quota_surface passed — while
// having priced **0 of 2,002** successful responses. Cause: scanUsage matched /"usage"\s*:\s*\{[^{}]*\}/,
// which cannot match a usage object containing a nested object, and every usage object the API sends now
// contains several (cache_creation, server_tool_use, output_tokens_details, iterations). The test passed
// because its fixture was a hand-written FLAT usage object — the one shape the broken regex could read.
//
// So: the fixtures in src/fixtures/usage_frames.jsonl are copied VERBATIM out of captured traffic
// (.probe/panel_run*.jsonl, the extension panel probe). Do not hand-write a fixture here. If you change
// scanUsage, it has to parse what was really sent.
//
//   node src/test_costing.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newUsage, scanUsage, usageCost, priceFor } from './config.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let fail = 0;
const ok = (n, c, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? `  - ${d}` : ''}`); if (!c) fail++; };

const FIXTURES = fs.readFileSync(path.join(HERE, 'fixtures', 'usage_frames.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l));
console.log(`${FIXTURES.length} captured usage objects from real traffic\n`);

const scan = (text) => scanUsage(newUsage(), text);

// --- 1. the fields the API actually sends ---
const a = scan(FIXTURES[0].text);   // message_start side, 1-hour cache write
ok('nested usage parses (input / output / cache read)',
  a.in === 2 && a.out === 8 && a.cr === 15787, JSON.stringify({ in: a.in, out: a.out, cr: a.cr }));
ok('cache write total parses', a.cw === 12019, `cw=${a.cw}`);
ok('cache write TTL split parses (5m vs 1h price differently: 1.25x vs 2x)',
  a.w1h === 12019 && a.w5 === 0, JSON.stringify({ w5: a.w5, w1h: a.w1h }));
ok('pricing multipliers are readable (speed, inference_geo)',
  a.speed === 'standard' && a.geo === 'global', JSON.stringify({ speed: a.speed, geo: a.geo }));

const b = scan(FIXTURES[1].text);   // final delta: thinking + server tools + nested iterations array
ok('the final message_delta output count wins (cumulative, must never be summed)',
  b.out === 10, `out=${b.out}`);
ok('server-side tool counts parse (billed per search, not per token)',
  b.search === 0 && b.fetch === 0, JSON.stringify({ search: b.search, fetch: b.fetch }));
ok('thinking tokens parse', b.think === 0, `think=${b.think}`);
ok('a nested `iterations` array does not leak its tokens into the totals',
  b.in === 2 && b.out === 10 && b.cw === 12019, JSON.stringify({ in: b.in, out: b.out, cw: b.cw }));

// --- 2. the regression itself, pinned ---
const oldRegex = (text) => { let hits = 0; for (const m of String(text).matchAll(/"usage"\s*:\s*\{[^{}]*\}/g)) hits++; return hits; };
ok('the old flat regex still finds NOTHING in real traffic (this is the bug, kept visible)',
  FIXTURES.every((f) => oldRegex(f.text) === 0), FIXTURES.map((f) => oldRegex(f.text)).join(','));
ok('the new scanner counts exactly one usage object per fixture',
  FIXTURES.map((f) => scan(f.text).objects).join(',') === '1,1,1,1',
  FIXTURES.map((f) => scan(f.text).objects).join(','));

// --- 3. frames arrive in pieces ---
const feed = (text, size) => { const acc = newUsage(); for (let i = 0; i < text.length; i += size) scanUsage(acc, text.slice(i, i + size)); return acc; };
for (const size of [7, 37, 200]) {
  const s = feed(FIXTURES[1].text, size);
  ok(`a frame cut into ${size}-char chunks still parses`, s.in === 2 && s.out === 10 && s.cw === 12019 && s.cr === 15787,
    JSON.stringify({ in: s.in, out: s.out, cw: s.cw, cr: s.cr }));
}
ok('a half-received frame is carried, not dropped, and the carry is not logged',
  (() => { const acc = newUsage(); scanUsage(acc, FIXTURES[1].text.slice(0, 60)); if (!acc.carry) return false;
    scanUsage(acc, FIXTURES[1].text.slice(60)); return acc.out === 10 && !('carry' in JSON.parse(JSON.stringify(acc))); })());
ok('a never-closing usage object cannot grow the carry without bound',
  (() => { const acc = newUsage(); for (let i = 0; i < 400; i++) scanUsage(acc, '"usage":{"x":"' + 'y'.repeat(1000));
    return acc.carry.length <= 128 * 1024; })(), `carry=${(scanUsage(newUsage(), 'x').carry || '').length}`);

// --- 4. braces that live inside strings ---
ok('braces inside a string do not derail the parse (a tool_result full of code)',
  (() => { const t = '{"content":"if (x) { return }{","is_error":false}]},"usage":{"input_tokens":11,"output_tokens":3}';
    const u = scan(t); return u.in === 11 && u.out === 3; })());

// --- 5. zero usage is zero, not a priced response ---
const z = scan(FIXTURES[2].text);
ok('an all-zero usage frame leaves the totals at zero (the caller must not count it as priced)',
  z.in === 0 && z.out === 0 && z.cw === 0 && z.cr === 0 && !((z.in || z.out || z.cw || z.cr) > 0),
  JSON.stringify(z));

// --- 6. the log record must not carry scanner internals ---
ok('usage object serializes cleanly into the log (no carry/objects keys)',
  (() => { const keys = Object.keys(JSON.parse(JSON.stringify(scan(FIXTURES[0].text))));
    return !keys.includes('carry') && !keys.includes('objects'); })());

console.log(fail ? `\n${fail} FAILED` : '\ntoken capture verified against captured traffic');
process.exit(fail ? 1 : 0);

// The VS Code status bar must name EVERY account, not just the serving one.
//
// Why this is a test and not a glance: the bar used to render one cell (the sticky account) and hide
// the other two in the hover. That is exactly the shape that silently degrades as accounts get parked,
// disabled or terms-walled — you cannot see the pool, only the survivor. These checks hold the rule:
// every configured account gets a cell, and a blocked one says WHEN rather than a percentage.
//
// vscode/extension.js is CommonJS and starts with require('vscode'), which does not exist outside the
// editor, so Module._load is intercepted. render() itself is pure: files in, text out.
//
//   node src/test_statusbar.mjs

import Module from 'node:module';
import { createRequire } from 'node:module';

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') return {}; // activate() is never called here; render() needs nothing
  return origLoad.call(this, request, ...rest);
};
const ext = createRequire(import.meta.url)('../vscode/extension.js');
Module._load = origLoad;

let fail = 0;
const ok = (n, c, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? `  - ${d}` : ''}`); if (!c) fail++; };

const NOW = 1_800_000_000_000; // fixed clock: the clocks printed below are derived from it
const HOUR = 3600_000;

const cfg = {
  host: '127.0.0.1', port: 8790, active: null, secretHeader: 'x-gw-secret',
  accounts: [
    { label: 'B', kind: 'vault' },
    { label: 'C', kind: 'vault' },
    { label: 'D', kind: 'vault' },
    { label: 'A', kind: 'vault', enabled: false },
  ],
};
const state = {
  // B: 5h window rejected, clears in 2h. Must read as a reopen time, never as a percentage.
  B: { activeAt: NOW - 9 * HOUR, u5h: 1, s5h: 'rejected', r5h: (NOW + 2 * HOUR) / 1000, u7d: 0.4, s7d: 'allowed', r7d: NOW / 1000 + 3 * 24 * 3600 },
  // C: terms wall. Not quota — a human has to sign in.
  C: { activeAt: NOW - 5 * HOUR, consentUntil: NOW + HOUR },
  // D: serving (newest activeAt), room left.
  D: { activeAt: NOW - 60_000, u5h: 0.28, s5h: 'allowed', r5h: NOW / 1000 + 2 * 3600, u7d: 0.25, s7d: 'allowed', r7d: NOW / 1000 + 5 * 24 * 3600 },
};
const status = { cost: { todayUsd: 1.234, totalUsd: 4.5, byAccount: { D: 4.5 }, byDay: {}, byModel: {} } };

const r = ext._render(cfg, state, status, true, NOW);
const bar = r.text.replace('$(pulse) ', '');
console.log(`bar: ${bar}\n`);

ok('every pool account is on the bar without hovering',
  ['B', 'C', 'D'].every((l) => new RegExp(`(^|[ ·])▸?${l}(?= |·|$)`).test(bar)), bar);
ok('a disabled account is still listed, marked off', /(^|[ ·])A off/.test(bar));
ok('the serving account is marked and comes first', bar.indexOf('▸D') < bar.indexOf(' B') && bar.includes('▸D'), bar.slice(0, 20));
ok('the serving account carries its 5h/7d usage', /▸D 28%\/25%/.test(bar));
ok('a quota-blocked account says WHEN, not a percentage', /B ⛔\d/.test(bar) && !/B \d/.test(bar));
ok('a terms-walled account says it needs terms, not a clock', /C ⚠terms/.test(bar));
ok('cost stays on the bar', /≈\$1\.23 api/.test(bar));
ok('no separate "opens" cell once every account is visible (it would repeat the ⛔ cell)', !/opens/.test(bar));

// The hover must still carry the detail the bar now cannot fit.
ok('hover still table-formats every account', ['B', 'C', 'D'].every((l) => r.tooltip.includes(`**${l}**`)));
ok('hover explains the terms wall', /accepts the updated Consumer Terms/.test(r.tooltip));
ok('alarm stays on when the whole pool is walled', ext._render(cfg,
  { B: { ...state.B, consentUntil: NOW + HOUR }, C: state.C, D: { ...state.D, s5h: 'rejected', r5h: (NOW + HOUR) / 1000 } },
  status, true, NOW).alarm === true);

// Degenerate pools must not render an empty or misleading bar.
const oneAcct = { ...cfg, accounts: [{ label: 'B', kind: 'vault' }] };
ok('single-account pool still names it', /gw: ▸B/.test(ext._render(oneAcct, { B: state.B }, status, true, NOW).text));
const allOff = ext._render({ ...cfg, accounts: [{ label: 'A', enabled: false }] }, {}, status, true, NOW).text;
ok('all accounts disabled: still lists them, marks them off, no fake usage', /A off/.test(allOff) && !/\d%/.test(allOff), allOff);
ok('no accounts configured at all says so', /none enabled/.test(ext._render({ ...cfg, accounts: [] }, {}, status, true, NOW).text));
ok('gateway down beats everything', /claude-gw DOWN/.test(ext._render(cfg, state, status, false, NOW).text));

// Length: the bar is right-aligned and VS Code hides neighbours when it overflows. Three accounts
// must stay readable; this is the ceiling the layout was designed for.
const three = ext._render({ ...cfg, accounts: cfg.accounts.slice(0, 3) }, state, status, true, NOW).text;
ok('three-account bar stays under 70 chars', three.length < 70, `${three.length}: ${three}`);

console.log(fail ? `\n${fail} FAILED` : '\nstatus bar shows the whole pool');
process.exit(fail ? 1 : 0);

// The owner's page: one scorecard per site, readable on a phone, no scripts.
// Signature: the shop's own glass front door. What a customer needs (hours, phone, address,
// prices, a way to book) is lettered on the glass like door vinyl; anything the agent could not
// find is a peeled-off gap; the score hangs on the door sign; the fixes are engraved on the kick plate.
import { readFileSync } from 'node:fs';
import type { Report, RunResult } from './agent.ts';

export const slug = (s: string) => s.toLowerCase().replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'site';
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Archivo (OFL), variable in weight and width, inlined so a saved report stays one file. */
export const ARCHIVO = readFileSync(new URL('./assets/archivo.woff2', import.meta.url));
const FONT_FACE = `@font-face { font-family: "Archivo"; src: url(data:font/woff2;base64,${ARCHIVO.toString('base64')}) format("woff2"); font-weight: 100 900; font-stretch: 62% 125%; font-display: block; }`;

const LABEL: Record<string, string> = { hours: 'Hours', contact: 'Call', location: 'Find us', prices: 'Prices', booking: 'Book' };
const SR_LABEL: Record<string, string> = { hours: 'When are you open?', contact: 'How do I reach you?', location: 'Where are you?', prices: 'What does it cost?', booking: 'How do I book or order?' };

// Lucide icons (ISC).
const ICON: Record<string, string> = {
  hours: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  contact: '<path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"/>',
  location: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
  prices: '<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/>',
  booking: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="m9 16 2 2 4-4"/>',
};
const icon = (q: string) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICON[q] ?? ICON.hours}</svg>`;

export function renderReport(report: Report, site: string, run: Pick<RunResult, 'turns' | 'toolCalls' | 'tokens' | 'ms'>): string {
  const tone = report.score >= 80 ? 'good' : report.score >= 50 ? 'fair' : 'poor';
  const word = tone === 'good' ? 'Come in' : tone === 'fair' ? 'Hard to find' : 'Closed';
  const rows = report.questions
    .map(
      (q) => `<li class="q ${q.found ? (q.problem ? 'partly' : 'yes') : 'no'}">
  <h3>${icon(q.question)}<span aria-hidden="true">${esc(LABEL[q.question] ?? q.question)}</span><span class="visually-hidden">${esc(SR_LABEL[q.question] ?? q.question)} ${q.found ? (q.problem ? 'Found, with a problem:' : 'Found:') : 'Not found.'}</span></h3>
  <div>${q.answer ? `<p class="vinyl">${esc(q.answer)}</p>` : '<p class="gap">Not on the site</p>'}
  ${q.problem ? `<p class="problem">${esc(q.problem)}</p>` : ''}</div>
</li>`,
    )
    .join('\n');
  const fixes = report.fixes.map((f) => `<li><strong>${esc(f.fix)}</strong> <span>${esc(f.why)}</span></li>`).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#1c3a2e">
<title>${esc(report.business)}: what a new customer finds</title>
<style>
  ${FONT_FACE}
  :root {
    --door: #1c3a2e; --door-dk: #132a21; --glass: #0c1814; --glass-2: #10201a;
    --gold: #dcae52; --vinyl: #ebe6d8; --dim: #8fa49a; --problem: #f2906f;
    --brass: #b38c3c; --brass-ink: #2e220a; --sign: #f3f2ee; --sign-red: #c22a2e;
    --good: #3f9a68; --fair: #dcae52; --poor: #c22a2e;
    --t-1: 0.8rem; --t0: 1rem; --t1: 1.25rem; --t2: 1.563rem; --t3: 1.953rem; --t4: 2.441rem; --t5: 3.052rem;
  }
  * { box-sizing: border-box; }
  html { background: var(--door); }
  body { margin: 0; color: var(--vinyl); font: 400 var(--t0)/1.5 "Archivo", "Helvetica Neue", sans-serif; }
  .door { max-width: 44rem; margin: 0 auto; padding: clamp(0.75rem, 3vw, 2rem); }
  .glass { position: relative; background: var(--glass); padding: clamp(1.5rem, 5vw, 3rem) clamp(1.25rem, 5vw, 3rem) 2.5rem; box-shadow: inset 0 0 0 6px var(--door-dk); overflow: hidden; }
  /* one pane reflection, because it is glass */
  .glass::before { content: ""; position: absolute; inset: 0; background: linear-gradient(115deg, transparent 58%, rgb(255 255 255 / 0.035) 58% 70%, transparent 70%); pointer-events: none; }
  .site { margin: 0; text-align: center; color: var(--gold); font: 600 var(--t-1)/1 "Archivo"; font-stretch: 125%; letter-spacing: 0.12em; text-transform: uppercase; overflow-wrap: anywhere; }
  h1 { margin: 0.6rem 0 0; text-align: center; color: var(--gold); font: 800 clamp(var(--t3), 7vw, var(--t5))/1 "Archivo"; font-stretch: 125%; letter-spacing: -0.01em; text-wrap: balance; }
  .hook { display: flex; justify-content: center; margin: 1.5rem 0 2.25rem; }
  .sign { position: relative; margin-top: 2rem; background: var(--sign); color: var(--sign-red); padding: 0.7rem 1.4rem 0.8rem; text-align: center; transform: rotate(-2deg); }
  .sign::before, .sign::after { content: ""; position: absolute; top: -2rem; width: 2px; height: 2.4rem; background: var(--dim); }
  .sign::before { left: 50%; transform: translateX(-1.6rem) rotate(28deg); transform-origin: bottom; }
  .sign::after { right: 50%; transform: translateX(1.6rem) rotate(-28deg); transform-origin: bottom; }
  .sign b { display: block; font: 800 var(--t5)/0.9 "Archivo"; font-stretch: 112%; font-variant-numeric: tabular-nums; }
  .sign b small { font-size: var(--t1); font-weight: 600; }
  .sign span { display: block; font: 700 var(--t0)/1.2 "Archivo"; font-stretch: 125%; text-transform: uppercase; letter-spacing: 0.08em; margin-top: 0.3rem; }
  .sign.good { color: #1f6b43; } .sign.fair { color: #8a5c0c; }
  ul { list-style: none; margin: 0; padding: 0; }
  .q { display: grid; grid-template-columns: 6.5rem 1fr; gap: 1rem; padding: 0.9rem 0; }
  .q + .q { border-top: 1px solid rgb(220 174 82 / 0.16); }
  .q h3 { margin: 0; display: flex; gap: 0.5rem; align-items: center; color: var(--gold); font: 700 var(--t-1)/1.2 "Archivo"; font-stretch: 125%; text-transform: uppercase; letter-spacing: 0.08em; padding-top: 0.25rem; }
  .ic { width: 1.1rem; height: 1.1rem; flex: none; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .q p { margin: 0; overflow-wrap: anywhere; }
  .vinyl { font-size: var(--t1); font-weight: 500; line-height: 1.35; }
  .gap { display: inline-block; color: var(--dim); font-size: var(--t0); padding: 0.2rem 0.6rem; border: 1.5px dashed rgb(143 164 154 / 0.6); }
  .no h3, .partly h3 { color: var(--problem); }
  .problem { color: var(--problem); margin-top: 0.35rem !important; font-size: var(--t0); }
  .kick { margin-top: 0.75rem; background: var(--brass); color: var(--brass-ink); padding: 1.25rem clamp(1.25rem, 5vw, 3rem) 1.4rem; box-shadow: inset 0 2px 0 rgb(255 255 255 / 0.25), inset 0 -2px 0 rgb(0 0 0 / 0.2); }
  .kick h2 { margin: 0 0 0.6rem; font: 800 var(--t0)/1 "Archivo"; font-stretch: 125%; text-transform: uppercase; letter-spacing: 0.1em; }
  .kick ol { margin: 0; padding-left: 1.3rem; display: grid; gap: 0.6rem; }
  .kick strong { font-weight: 700; }
  .kick span { display: block; }
  .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  footer { margin: 1rem 0 0; color: var(--dim); font-size: var(--t-1); text-align: center; }
  @media (max-width: 30rem) { .q { grid-template-columns: 1fr; gap: 0.35rem; } }
</style>
</head>
<body>
<main class="door">
  <div class="glass">
    <p class="site">${esc(site)}</p>
    <h1>${esc(report.business)}</h1>
    <div class="hook"><div class="sign ${tone}" role="img" aria-label="Score ${report.score} out of 100: ${word}"><b>${report.score}<small>/100</small></b><span>${word}</span></div></div>
    <ul>${rows}</ul>
  </div>
  ${fixes ? `<section class="kick"><h2>Fix first</h2>\n<ol>${fixes}</ol></section>` : ''}
  <footer>Checked in ${(run.ms / 1000).toFixed(1)} s: ${run.turns} model calls, ${run.toolCalls.length} tool calls, ${(run.tokens.input + run.tokens.output).toLocaleString('en-US')} tokens</footer>
</main>
</body>
</html>
`;
}

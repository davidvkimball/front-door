// The owner's page: one scorecard per site, readable on a phone, one self-contained file.
// Signature: the shop's own glass front door. What a customer needs (hours, phone, address,
// prices, a way to book) is lettered on the glass like door vinyl; anything the agent could not
// find is a peeled-off gap; the score hangs on the door sign; the fixes are engraved on the kick plate.
import { readFileSync } from 'node:fs';
import type { Report, RunResult } from './agent.ts';

export const slug = (s: string) => s.toLowerCase().replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'site';
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Archivo (OFL), variable in weight and width, inlined so a saved report stays one file. */
export const ARCHIVO = readFileSync(new URL('./assets/archivo.woff2', import.meta.url));
/** Motion (MIT, motion.dev): animate (mini, WAAPI), spring and stagger only, about 6 KB gzipped. Inlined for the same reason. */
export const MOTION = readFileSync(new URL('./assets/motion.min.js', import.meta.url), 'utf8');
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

// The door gets lettered when it opens: the shop name and each answer are applied like vinyl,
// left to right, one row after another; the sign drops onto its nail and swings to rest on a
// spring; the kick plate fades in last. With reduced motion none of this runs: the finished door
// is there from the first paint. Uses Motion's animate (WAAPI), spring and stagger.
const ENTRANCE = `(() => {
  const root = document.documentElement;
  if (!root.classList.contains('anim') || !window.Motion) { root.classList.remove('anim'); return; }
  const { animate, spring, stagger } = window.Motion;
  const ease = [0.2, 0.8, 0.2, 1];
  const all = (s) => [...document.querySelectorAll(s)];
  const wipe = { clipPath: ['inset(0 100% 0 0)', 'inset(0 0% 0 0)'] };
  const run = [
    animate(all('.site, h1'), wipe, { duration: 0.45, delay: stagger(0.12), ease }),
    animate(all('.sign'), { rotate: ['-16deg', '-2deg'] }, { type: spring, stiffness: 140, damping: 7, delay: 0.25 }),
    animate(all('.vinyl'), wipe, { duration: 0.4, delay: stagger(0.09, { startDelay: 0.45 }), ease }),
    animate(all('.gap, .problem'), { opacity: [0, 1] }, { duration: 0.3, delay: stagger(0.09, { startDelay: 0.6 }) }),
    animate(all('.kick, footer'), { opacity: [0, 1], transform: ['translateY(0.5rem)', 'none'] }, { duration: 0.35, delay: stagger(0.1, { startDelay: 0.95 }), ease }),
  ];
  Promise.all(run.map((a) => a.finished)).then(() => root.classList.remove('anim'), () => root.classList.remove('anim'));
})();`;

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
<script>if (!matchMedia('(prefers-reduced-motion: reduce)').matches) { document.documentElement.classList.add('anim'); setTimeout(() => document.documentElement.classList.remove('anim'), 3000); }</script>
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
  .glass { position: relative; background: var(--glass); padding: clamp(1.5rem, 5vw, 3rem) clamp(1.25rem, 5vw, 3rem) clamp(1rem, 3vw, 2rem); box-shadow: inset 0 0 0 6px var(--door-dk); overflow: hidden; }
  /* one pane reflection, because it is glass */
  .glass::before { content: ""; position: absolute; inset: 0; background: linear-gradient(115deg, transparent 58%, rgb(255 255 255 / 0.035) 58% 70%, transparent 70%); pointer-events: none; }
  .site { margin: 0; text-align: center; color: var(--gold); font: 600 var(--t-1)/1 "Archivo"; font-stretch: 125%; letter-spacing: 0.12em; text-transform: uppercase; overflow-wrap: anywhere; }
  h1 { margin: 0.6rem 0 0; text-align: center; color: var(--gold); font: 800 clamp(var(--t3), 7vw, var(--t5))/1 "Archivo"; font-stretch: 125%; letter-spacing: -0.01em; text-wrap: balance; }
  .hook { display: flex; justify-content: center; margin: 1.5rem 0 2.25rem; }
  /* the sign hangs from one nail: the cord meets there, and the sign swings around it */
  .sign { position: relative; margin-top: 2.25rem; background: var(--sign); color: var(--sign-red); padding: 0.75rem 1.5rem; text-align: center; rotate: -2deg; transform-origin: 50% -2rem; box-shadow: 0 0.5rem 1rem rgb(0 0 0 / 0.35); }
  .cord { position: absolute; left: 50%; top: -2.25rem; width: 4rem; height: 2.5rem; translate: -50% 0; overflow: visible; fill: none; stroke: var(--dim); stroke-width: 1.5; }
  .cord circle { fill: var(--gold); stroke: var(--door-dk); stroke-width: 1.5; }
  .sign b { display: block; font: 800 var(--t5)/0.9 "Archivo"; font-stretch: 112%; font-variant-numeric: tabular-nums; }
  .sign b small { font-size: var(--t1); font-weight: 600; }
  .sign span { display: block; font: 700 var(--t0)/1.2 "Archivo"; font-stretch: 125%; text-transform: uppercase; letter-spacing: 0.08em; margin-top: 0.25rem; padding-left: 0.08em; }
  .sign.good { color: #1f6b43; } .sign.fair { color: #8a5c0c; }
  ul { list-style: none; margin: 0; padding: 0; }
  .q { --line: calc(var(--t1) * 1.35); display: grid; grid-template-columns: 7rem 1fr; gap: 1rem; align-items: start; padding: 1rem 0; }
  .q + .q { border-top: 1px solid rgb(220 174 82 / 0.16); }
  .q h3 { margin: 0; display: flex; gap: 0.5rem; align-items: center; min-height: var(--line); color: var(--gold); font: 700 var(--t-1)/1 "Archivo"; font-stretch: 125%; text-transform: uppercase; letter-spacing: 0.08em; }
  .ic { width: 1.1rem; height: 1.1rem; flex: none; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .q p { margin: 0; overflow-wrap: anywhere; }
  .vinyl { font-size: var(--t1); font-weight: 500; line-height: var(--line); }
  /* the peeled gap is exactly one lettered line tall, so the rows keep one rhythm */
  .gap { display: inline-flex; align-items: center; height: var(--line); color: var(--dim); font-size: var(--t0); line-height: 1; padding: 0 0.6rem; border: 1.5px dashed rgb(143 164 154 / 0.6); }
  .no h3, .partly h3 { color: var(--problem); }
  .problem { color: var(--problem); margin-top: 0.5rem !important; font-size: var(--t0); line-height: 1.4; }
  /* the brass kick plate: brushed grain, a screw in each corner, fixes engraved on a number column */
  .kick { position: relative; margin-top: 0.75rem; background: repeating-linear-gradient(90deg, rgb(255 255 255 / 0.04) 0 1px, transparent 1px 3px), linear-gradient(180deg, #c29a48, var(--brass) 45%, #a37e33); color: var(--brass-ink); padding: 1.5rem clamp(1.25rem, 5vw, 3rem); box-shadow: inset 0 2px 0 rgb(255 255 255 / 0.25), inset 0 -2px 0 rgb(0 0 0 / 0.2); }
  .kick::before { content: ""; position: absolute; inset: 0.55rem; pointer-events: none; --screw: radial-gradient(circle at 40% 40%, #e3c27a 0 0.08rem, #7a5c22 0.24rem, transparent 0.25rem); background: var(--screw) left top / 0.5rem 0.5rem no-repeat, var(--screw) right top / 0.5rem 0.5rem no-repeat, var(--screw) left bottom / 0.5rem 0.5rem no-repeat, var(--screw) right bottom / 0.5rem 0.5rem no-repeat; }
  .kick h2 { margin: 0 0 0.75rem; font: 800 var(--t0)/1 "Archivo"; font-stretch: 125%; text-transform: uppercase; letter-spacing: 0.1em; }
  .kick ol { margin: 0; padding: 0; list-style: none; counter-reset: fix; display: grid; gap: 0.75rem; }
  .kick li { counter-increment: fix; display: grid; grid-template-columns: 1.5rem 1fr; }
  .kick li::before { content: counter(fix); font: 800 var(--t0)/1.5 "Archivo"; font-stretch: 125%; font-variant-numeric: tabular-nums; }
  .kick strong { font-weight: 700; }
  .kick span { display: block; grid-column: 2; }
  .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  footer { margin: 1rem 0 0; color: var(--dim); font-size: var(--t-1); text-align: center; }
  @media (max-width: 30rem) { .q { grid-template-columns: 1fr; gap: 0.5rem; } .q h3 { min-height: 0; } }
  /* Motion only runs when the reader allows it: set before first paint, cleared when done (or after 3 s if the script never runs) */
  .anim h1, .anim .site, .anim .vinyl { clip-path: inset(0 100% 0 0); }
  .anim .gap, .anim .problem, .anim .kick, .anim footer { opacity: 0; }
  .anim .sign { rotate: -16deg; }
</style>
</head>
<body>
<main class="door">
  <div class="glass">
    <p class="site">${esc(site)}</p>
    <h1>${esc(report.business)}</h1>
    <div class="hook"><div class="sign ${tone}" role="img" aria-label="Score ${report.score} out of 100: ${word}"><svg class="cord" viewBox="0 0 64 40" aria-hidden="true"><path d="M6 40 32 6 58 40"/><circle cx="32" cy="6" r="4"/></svg><b>${report.score}<small>/100</small></b><span>${word}</span></div></div>
    <ul>${rows}</ul>
  </div>
  ${fixes ? `<section class="kick"><h2>Fix first</h2>\n<ol>${fixes}</ol></section>` : ''}
  <footer>Checked in ${(run.ms / 1000).toFixed(1)} s: ${run.turns} model calls, ${run.toolCalls.length} tool calls, ${(run.tokens.input + run.tokens.output).toLocaleString('en-US')} tokens</footer>
</main>
<script>${MOTION}</script>
<script>${ENTRANCE}</script>
</body>
</html>
`;
}

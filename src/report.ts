// The owner's page: one scorecard per site, readable on a phone, no scripts.
import type { Report, RunResult } from './agent.ts';

export const slug = (s: string) => s.toLowerCase().replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'site';
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const LABEL: Record<string, string> = { hours: 'When are you open?', contact: 'How do I reach you?', location: 'Where are you?', prices: 'What does it cost?', booking: 'How do I book or order?' };

export function renderReport(report: Report, site: string, run: Pick<RunResult, 'turns' | 'toolCalls' | 'tokens' | 'ms'>): string {
  const tone = report.score >= 80 ? 'good' : report.score >= 50 ? 'fair' : 'poor';
  const rows = report.questions
    .map(
      (q) => `<li class="q ${q.found ? (q.problem ? 'partly' : 'yes') : 'no'}">
  <span class="mark" aria-hidden="true">${q.found && !q.problem ? '&#10003;' : '&#33;'}</span>
  <span class="visually-hidden">${q.found ? (q.problem ? 'Found, with a problem:' : 'Found:') : 'Not found:'}</span>
  <div><h3>${esc(LABEL[q.question] ?? q.question)}</h3>
  <p>${q.answer ? esc(q.answer) : '<em>A customer could not find this.</em>'}</p>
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
<title>${esc(report.business)}: what a new customer finds</title>
<style>
  :root { --ink: #1d1a16; --muted: #6b645b; --paper: #f7f3ec; --card: #fffdf9; --line: #e4dccf; --good: #2f6b45; --fair: #9a6412; --poor: #a33a2c; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--paper); color: var(--ink); font: 17px/1.5 ui-serif, Georgia, "Times New Roman", serif; }
  main { max-width: 44rem; margin: 0 auto; padding: 2.5rem 1.25rem 4rem; }
  .kicker { font: 600 0.8rem/1 system-ui, sans-serif; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
  h1 { font-size: clamp(1.8rem, 5vw, 2.6rem); line-height: 1.1; margin: 0.5rem 0 1.5rem; }
  .score { display: flex; align-items: baseline; gap: 0.75rem; padding: 1.25rem 1.5rem; background: var(--card); border: 1px solid var(--line); border-left: 6px solid var(--${tone}); }
  .score b { font-size: 3rem; line-height: 1; color: var(--${tone}); }
  .score span { color: var(--muted); font-family: system-ui, sans-serif; font-size: 0.95rem; }
  h2 { font-size: 1.25rem; margin: 2.5rem 0 0.75rem; }
  ul { list-style: none; padding: 0; margin: 0; }
  .q { display: grid; grid-template-columns: 2rem 1fr; gap: 0.75rem; padding: 1rem 0; border-bottom: 1px solid var(--line); }
  .q h3 { margin: 0 0 0.25rem; font: 600 1rem/1.3 system-ui, sans-serif; }
  .q p { margin: 0; overflow-wrap: anywhere; }
  .mark { width: 1.75rem; height: 1.75rem; border-radius: 50%; display: grid; place-items: center; font: 700 0.95rem/1 system-ui, sans-serif; color: #fff; }
  .yes .mark { background: var(--good); }
  .no .mark { background: var(--poor); }
  .partly .mark { background: var(--fair); }
  .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .problem { color: var(--poor); margin-top: 0.35rem !important; font-size: 0.95rem; }
  ol { padding-left: 1.25rem; }
  ol li { margin-bottom: 0.75rem; }
  ol span { display: block; color: var(--muted); }
  footer { margin-top: 3rem; color: var(--muted); font: 0.85rem/1.5 system-ui, sans-serif; }
</style>
</head>
<body>
<main>
  <p class="kicker">Front Door check · ${esc(site)}</p>
  <h1>${esc(report.business)}</h1>
  <div class="score"><b>${report.score}</b><span>out of 100: how easily a new customer gets what they came for</span></div>
  <h2>Five questions every customer has</h2>
  <ul>${rows}</ul>
  ${fixes ? `<h2>Fix these first</h2>\n<ol>${fixes}</ol>` : ''}
  <footer>Checked by an AI agent in ${(run.ms / 1000).toFixed(1)} seconds: ${run.turns} model calls, ${run.toolCalls.length} tool calls, ${(run.tokens.input + run.tokens.output).toLocaleString('en-US')} tokens.</footer>
</main>
</body>
</html>
`;
}

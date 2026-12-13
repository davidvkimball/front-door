// A small local web page for Front Door: type an address (or pick a sample site), watch the agent's
// steps arrive as it works, then read the scorecard. Every check is traced to Sentry like a CLI run.
//
//   GET /                         the page
//   GET /api/check?url=...&mode=  server-sent events: one "step" per model or tool call, then "done"
import { createServer, type Server } from 'node:http';
import { checkSite, type AgentEvent, type ModelClient } from './agent.ts';
import { renderReport, slug, esc } from './report.ts';
import type { ToolMode } from './tools.ts';

export interface AppOptions {
  client: ModelClient;
  model: string;
  /** Sample sites offered as buttons (label to address). */
  samples: Record<string, string>;
  defaultMode?: ToolMode;
}

export function createApp(opts: AppOptions): Server {
  // Each check spends model tokens: only this page may start one. Another site open in the same
  // browser (a cross-site request, or a DNS-rebound host name) is refused.
  const fromThisPage = (req: { headers: Record<string, string | string[] | undefined> }) => {
    const host = String(req.headers.host ?? '').replace(/:\d+$/, '');
    return req.headers['sec-fetch-site'] !== 'cross-site' && ['127.0.0.1', 'localhost', '[::1]'].includes(host);
  };
  return createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://localhost');
    if (u.pathname === '/') {
      // ?check=<sample or address>&replay=1 runs the check first and replays its events on load
      // (for screenshots and slow connections); without replay the page streams it live.
      const check = u.searchParams.get('check');
      let replay: { event: string; data: unknown }[] | undefined;
      // Replays are for screenshots of the sample shops only, and only from this machine's own pages.
      if (check && u.searchParams.has('replay') && opts.samples[check] && fromThisPage(req)) {
        replay = [];
        const site = opts.samples[check];
        await runCheck(opts, site, u.searchParams.get('mode') === 'raw' ? 'raw' : (opts.defaultMode ?? 'lean'), (event, data) => replay!.push({ event, data }));
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(opts, replay));
      return;
    }
    if (u.pathname === '/favicon.svg') {
      res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(FAVICON);
      return;
    }
    if (u.pathname === '/api/check') {
      if (!fromThisPage(req)) {
        res.writeHead(403, { 'content-type': 'text/plain' }).end('Checks can only be started from the Front Door page.');
        return;
      }
      let site = (u.searchParams.get('url') ?? '').trim();
      if (site && !/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(site)) site = `https://${site}`;
      let valid = false;
      try {
        valid = ['http:', 'https:'].includes(new URL(site).protocol);
      } catch {
        valid = false;
      }
      const mode: ToolMode = u.searchParams.get('mode') === 'raw' ? 'raw' : (opts.defaultMode ?? 'lean');
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      if (!valid) {
        send('failed', { error: 'Type a full web address, like https://example.com/' });
        res.end();
        return;
      }
      await runCheck(opts, site, mode, send);
      res.end();
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  });
}

/** Run one check, reporting start, every step, and done or failed through `send`. */
async function runCheck(opts: AppOptions, site: string, mode: ToolMode, send: (event: string, data: unknown) => void): Promise<void> {
  const label = Object.entries(opts.samples).find(([, v]) => v === site)?.[0] ?? site;
  send('start', { site, label, mode, model: opts.model });
  const r = await checkSite(site, {
    client: opts.client,
    model: opts.model,
    mode,
    conversationId: `web-${slug(label)}-${Date.now().toString(36)}`,
    onEvent: (e: AgentEvent) => send('step', e),
  });
  if (r.report) send('done', { html: renderReport(r.report, label, r), score: r.report.score, tokens: r.tokens, ms: r.ms, turns: r.turns, tools: r.toolCalls.length });
  else send('failed', { error: r.error ?? 'The check did not finish.' });
}

/** JSON safe to put inside a <script> element. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#1d1a16"/><rect x="10" y="7" width="12" height="19" rx="1.5" fill="none" stroke="#f7f3ec" stroke-width="2.4"/><circle cx="19" cy="17" r="1.6" fill="#c98a2b"/></svg>`;

function page(opts: AppOptions, replay?: { event: string; data: unknown }[]): string {
  const samples = Object.entries(opts.samples)
    .map(([label, url]) => `<button type="button" class="sample" data-label="${esc(label)}" data-url="${esc(url)}">${esc(SAMPLE_NAMES[label] ?? label)}</button>`)
    .join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Front Door: check a website like a new customer</title>
<meta name="description" content="An AI agent that visits a small business website the way a first-time customer does, traced with Sentry.">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>
  :root { --ink: #1d1a16; --muted: #6b645b; --paper: #f7f3ec; --card: #fffdf9; --line: #e4dccf; --good: #2f6b45; --amber: #9a6412; --poor: #a33a2c; --focus: #1f5fbf; }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  body { margin: 0; background: var(--paper); color: var(--ink); font: 17px/1.5 ui-serif, Georgia, "Times New Roman", serif; }
  .wrap { max-width: 72rem; margin: 0 auto; padding: 2.5rem 1.25rem 4rem; }
  .kicker { font: 600 0.8rem/1 system-ui, sans-serif; letter-spacing: 0.1em; text-transform: uppercase; color: var(--amber); margin: 0; }
  h1 { font-size: clamp(2.2rem, 6vw, 3.6rem); line-height: 1; margin: 0.6rem 0 0.8rem; letter-spacing: -0.01em; }
  .lede { color: #4a443c; max-width: 38rem; margin: 0 0 2rem; font-size: 1.1rem; }
  form { display: flex; gap: 0.6rem; flex-wrap: wrap; align-items: end; }
  label { display: block; font: 600 0.85rem/1.2 system-ui, sans-serif; margin-bottom: 0.4rem; }
  .field { flex: 1 1 22rem; }
  input[type=text] { width: 100%; font: 1rem/1.2 system-ui, sans-serif; padding: 0.8rem 0.9rem; border: 1px solid #b9ae9d; background: var(--card); color: var(--ink); border-radius: 4px; }
  button { font: 600 0.95rem/1 system-ui, sans-serif; padding: 0.85rem 1.1rem; border-radius: 4px; border: 1px solid var(--ink); background: var(--ink); color: var(--paper); cursor: pointer; }
  button.sample { background: transparent; color: var(--ink); border-color: #b9ae9d; padding: 0.6rem 0.8rem; font-weight: 500; }
  button:hover { background: #3a342c; color: var(--paper); }
  button.sample:hover { background: var(--card); color: var(--ink); border-color: var(--ink); }
  button:disabled { opacity: 0.55; cursor: progress; }
  :focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
  .samples { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; margin: 0.9rem 0 0; font: 0.9rem/1.2 system-ui, sans-serif; color: var(--muted); }
  .mode { font: 0.9rem/1.2 system-ui, sans-serif; color: var(--muted); display: flex; gap: 0.4rem; align-items: center; margin-top: 0.9rem; }
  .grid { display: grid; grid-template-columns: minmax(0, 22rem) minmax(0, 1fr); gap: 2rem; margin-top: 2.5rem; align-items: start; }
  .panel { background: var(--card); border: 1px solid var(--line); }
  .panel h2 { font: 600 0.8rem/1 system-ui, sans-serif; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); margin: 0; padding: 1rem 1.1rem; border-bottom: 1px solid var(--line); }
  ol.steps { list-style: none; margin: 0; padding: 0.4rem 0; font: 0.88rem/1.35 ui-monospace, "SF Mono", Menlo, monospace; min-height: 6rem; }
  ol.steps li { display: grid; grid-template-columns: 0.7rem 1fr; gap: 0.6rem; padding: 0.45rem 1.1rem; }
  ol.steps li::before { content: ""; width: 0.6rem; height: 0.6rem; margin-top: 0.3rem; border-radius: 2px; background: #c98a2b; }
  ol.steps li.tool::before { background: var(--good); }
  ol.steps li.fail::before { background: var(--poor); }
  ol.steps li.warn::before { background: transparent; border: 2px solid var(--poor); }
  ol.steps li.note::before { background: var(--muted); }
  ol.steps .sub { display: block; color: var(--muted); overflow-wrap: anywhere; }
  .totals { padding: 0.8rem 1.1rem; border-top: 1px solid var(--line); font: 0.85rem/1.4 system-ui, sans-serif; color: var(--muted); }
  .empty { padding: 1rem 1.1rem; color: var(--muted); font: 0.9rem/1.5 system-ui, sans-serif; margin: 0; }
  iframe { width: 100%; height: 70rem; border: 0; display: block; background: var(--paper); }
  .placeholder { padding: 3rem 1.5rem; text-align: center; color: var(--muted); font: 0.95rem/1.5 system-ui, sans-serif; }
  .error { color: var(--poor); }
  @media (max-width: 52rem) { .grid { grid-template-columns: 1fr; } iframe { height: 80rem; } }
</style>
</head>
<body>
<main class="wrap">
  <p class="kicker">Front Door · traced with Sentry</p>
  <h1>See your website like a new customer</h1>
  <p class="lede">An AI agent opens the site, looks for your hours, phone, address, prices and a way to book, tests the links, and tells you what got in the way.</p>
  <form id="f">
    <div class="field">
      <label for="url">Website address</label>
      <input id="url" name="url" type="text" inputmode="url" autocomplete="url" placeholder="https://yourshop.com/" required>
    </div>
    <button id="go" type="submit">Check it</button>
  </form>
  <div class="samples"><span>Or try a sample shop:</span>${samples}</div>
  <label class="mode"><input type="checkbox" id="raw"> Use the naive raw-HTML tools (the "before" version)</label>

  <div class="grid">
    <section class="panel" aria-labelledby="steps-h">
      <h2 id="steps-h">What the agent is doing</h2>
      <ol class="steps" id="steps" aria-live="polite"></ol>
      <p class="empty" id="steps-empty">Each model call and tool call shows up here as it happens, the same spans Sentry records.</p>
      <div class="totals" id="totals" hidden></div>
    </section>
    <section class="panel" aria-labelledby="report-h">
      <h2 id="report-h">Scorecard</h2>
      <div class="placeholder" id="placeholder">The owner's scorecard appears here when the agent is done.</div>
      <iframe id="report" title="Scorecard" hidden></iframe>
    </section>
  </div>
</main>
<script>
const $ = (id) => document.getElementById(id);
let replayEvents = ${replay ? scriptJson(replay) : 'null'};
const steps = $('steps'), totals = $('totals'), go = $('go'), frame = $('report'), placeholder = $('placeholder');
let source;
const n = (v) => v.toLocaleString('en-US');
function add(cls, main, sub) {
  $('steps-empty').hidden = true;
  const li = document.createElement('li');
  li.className = cls;
  const text = document.createElement('span');
  text.textContent = main;
  if (sub) { const s = document.createElement('span'); s.className = 'sub'; s.textContent = sub; text.append(s); }
  li.append(text);
  steps.append(li);
}
function run(url) {
  if (source) source.close();
  steps.textContent = '';
  totals.hidden = true;
  frame.hidden = true;
  placeholder.hidden = false;
  placeholder.textContent = 'Checking...';
  placeholder.classList.remove('error');
  go.disabled = true;
  const mode = $('raw').checked ? 'raw' : 'lean';
  const state = { tokens: 0, cached: 0, calls: 0, tools: 0 };
  handlers = makeHandlers(state);
  if (replayEvents) { replayEvents.forEach((e) => handlers[e.event](e.data)); replayEvents = null; return; }
  source = new EventSource('/api/check?url=' + encodeURIComponent(url) + '&mode=' + mode);
  for (const name of ['start', 'step', 'done', 'failed']) source.addEventListener(name, (e) => handlers[name](JSON.parse(e.data)));
  source.onerror = () => { if (go.disabled) { placeholder.textContent = 'Lost the connection to the agent.'; placeholder.classList.add('error'); finish(); } };
}
let handlers;
let origin = '';
const short = (u) => (origin && u.startsWith(origin) ? u.slice(origin.length) || '/' : u);
function makeHandlers(st) {
  return {
  start: (d) => { origin = (() => { try { return new URL(d.site).origin; } catch { return ''; } })(); add('note', 'Opening ' + d.label, d.model + ', ' + d.mode + ' tools'); },
  step: (d) => {
    if (d.kind === 'chat') {
      st.calls++; st.tokens += d.inputTokens + d.outputTokens; st.cached += d.cacheRead;
      add('chat', 'chat · model call ' + d.turn, n(d.inputTokens) + ' tokens in' + (d.cacheRead ? ' (' + n(d.cacheRead) + ' cached)' : '') + ', ' + n(d.outputTokens) + ' out, ' + (d.ms / 1000).toFixed(1) + ' s');
    } else {
      st.tools++;
      add(!d.ok ? 'fail' : /^Dead/.test(d.summary) ? 'warn' : 'tool', d.name + (d.url ? ' ' + short(d.url) : ''), d.summary);
    }
    totals.hidden = false;
    totals.textContent = st.calls + ' model calls, ' + st.tools + ' tool calls, ' + n(st.tokens) + ' tokens' + (st.cached ? ', ' + n(st.cached) + ' read from cache' : '');
  },
  done: (d) => {
    frame.srcdoc = d.html;
    frame.hidden = false;
    placeholder.hidden = true;
    totals.textContent += ', ' + (d.ms / 1000).toFixed(1) + ' s. Score ' + d.score + '.';
    finish();
  },
  failed: (d) => {
    placeholder.textContent = d.error;
    placeholder.classList.add('error');
    finish();
  },
  };
}
function finish() { go.disabled = false; if (source) source.close(); }
$('f').addEventListener('submit', (e) => { e.preventDefault(); const v = $('url').value.trim(); if (v) run(v); });
const auto = new URLSearchParams(location.search).get('check');
if (auto) { const b = document.querySelector('.sample[data-label="' + CSS.escape(auto) + '"]'); const target = b ? b.dataset.url : auto; $('url').value = target; run(target); }
document.querySelectorAll('.sample').forEach((b) => b.addEventListener('click', () => { $('url').value = b.dataset.url; run(b.dataset.url); }));
</script>
</body>
</html>
`;
}

const SAMPLE_NAMES: Record<string, string> = { harbor: 'Harbor Street Bikes', juniper: 'Juniper Family Dental', kettle: 'Kettle & Crumb' };

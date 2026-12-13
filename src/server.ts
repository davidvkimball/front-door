// A small local web page for Front Door: type an address (or pick a sample site), watch the agent's
// steps arrive as it works, then read the scorecard. Every check is traced to Sentry like a CLI run.
//
//   GET /                         the page
//   GET /api/check?url=...&mode=  server-sent events: one "step" per model or tool call, then "done"
import { createServer, type Server } from 'node:http';
import { checkSite, type AgentEvent, type ModelClient } from './agent.ts';
import { renderReport, slug, esc, ARCHIVO, MOTION } from './report.ts';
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
    if (u.pathname === '/fonts/archivo.woff2') {
      res.writeHead(200, { 'content-type': 'font/woff2', 'cache-control': 'public, max-age=31536000, immutable' }).end(ARCHIVO);
      return;
    }
    if (u.pathname === '/motion.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400' }).end(MOTION);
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

const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#1c3a2e"/><rect x="8" y="4" width="16" height="25" fill="#0c1814" stroke="#dcae52" stroke-width="2"/><circle cx="20.5" cy="17" r="1.8" fill="#dcae52"/></svg>`;

// Lucide icons (ISC), inlined once and reused with <use>.
const ICONS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">
<symbol id="i-door" viewBox="0 0 24 24"><path d="M11 20H2"/><path d="M11 4.562v16.157a1 1 0 0 0 1.242.97L19 20V5.562a2 2 0 0 0-1.515-1.94l-4-1A2 2 0 0 0 11 4.561z"/><path d="M11 4H8a2 2 0 0 0-2 2v14"/><path d="M14 12h.01"/><path d="M22 20h-3"/></symbol>
<symbol id="i-chat" viewBox="0 0 24 24"><path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/></symbol>
<symbol id="i-globe" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></symbol>
<symbol id="i-alert" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></symbol>
<symbol id="i-x" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></symbol>
<symbol id="i-flag" viewBox="0 0 24 24"><path d="M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528"/></symbol>
</svg>`;

function page(opts: AppOptions, replay?: { event: string; data: unknown }[]): string {
  const samples = Object.entries(opts.samples)
    .map(([label, url]) => `<button type="button" class="sample" data-label="${esc(label)}" data-url="${esc(url)}">${esc(SAMPLE_NAMES[label] ?? label)}</button>`)
    .join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Front Door: see your website like a new customer</title>
<meta name="description" content="An AI agent that visits a small business website the way a first-time customer does, traced with Sentry.">
<meta name="theme-color" content="#16201b">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preload" href="/fonts/archivo.woff2" as="font" type="font/woff2" crossorigin>
<style>
  @font-face { font-family: "Archivo"; src: url(/fonts/archivo.woff2) format("woff2"); font-weight: 100 900; font-stretch: 62% 125%; font-display: swap; }
  :root {
    /* the sidewalk outside the shop, the door, and its gold leaf */
    --street: #16201b; --street-2: #1d2a24; --door: #1c3a2e; --glass: #0c1814;
    --gold: #dcae52; --gold-hi: #ecc46f; --ink: #ebe6d8; --dim: #95a89e; --line: #2c3b34;
    --problem: #f2906f; --ok: #6cc08f;
    --t-1: 0.8rem; --t0: 1rem; --t1: 1.25rem; --t2: 1.563rem; --t3: 1.953rem; --t4: 2.441rem; --t5: 3.052rem;
    --ease: cubic-bezier(0.2, 0.8, 0.2, 1);
    --gutter: max(1.25rem, env(safe-area-inset-left));
  }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  body { margin: 0; background: var(--street); color: var(--ink); font: 400 var(--t0)/1.5 "Archivo", "Helvetica Neue", sans-serif; }
  .wrap { max-width: 76rem; margin: 0 auto; padding: 2rem var(--gutter) 4rem; display: grid; gap: 2.5rem; grid-template-columns: minmax(0, 26rem) minmax(0, 1fr); grid-template-areas: "intro stage" "side stage"; grid-template-rows: auto 1fr; align-items: start; column-gap: 2.5rem; row-gap: 0; }
  .intro { grid-area: intro; } .stage { grid-area: stage; } .side { grid-area: side; }
  .mark { display: flex; align-items: center; gap: 0.5rem; color: var(--gold); font: 800 var(--t1)/1 "Archivo"; font-stretch: 125%; margin: 0 0 2.5rem; }
  .ic { width: 1.2em; height: 1.2em; flex: none; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  h1 { font: 800 clamp(var(--t3), 4.2vw, var(--t4))/1.02 "Archivo"; font-stretch: 112%; margin: 0 0 2rem; letter-spacing: -0.01em; }
  form { display: grid; gap: 1rem; }
  input[type=text] { width: 100%; font: 600 var(--t2)/1.2 "Archivo"; font-stretch: 100%; padding: 0.4rem 0 0.5rem; border: 0; border-bottom: 2px solid var(--gold); background: transparent; color: var(--ink); border-radius: 0; }
  input[type=text]::placeholder { color: #5f7268; }
  input[type=text]:focus { outline: none; border-bottom-color: var(--gold-hi); box-shadow: 0 2px 0 var(--gold-hi); }
  button { font: 700 var(--t0)/1 "Archivo"; font-stretch: 112%; min-height: 48px; padding: 0 1.4rem; border: 0; background: var(--gold); color: #1a1406; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem; transition: background-color 150ms var(--ease); }
  #go { justify-self: start; }
  button:hover { background: var(--gold-hi); }
  button:active { background: #c99a40; }
  button:disabled { background: #6b6040; color: #2a2414; cursor: progress; }
  :focus-visible { outline: 3px solid var(--gold-hi); outline-offset: 3px; }
  /* sample shops: one per line, each a full 44px row, all on the form's left edge */
  .samples { display: grid; justify-items: start; margin: 2rem 0 0; color: var(--dim); }
  .samples > span { font-size: var(--t-1); line-height: 1; margin-bottom: 0.25rem; }
  button.sample { background: transparent; color: var(--ink); padding: 0; min-height: 44px; font-weight: 500; font-stretch: 100%; text-decoration: underline; text-decoration-color: var(--gold); text-decoration-thickness: 1.5px; text-underline-offset: 0.35em; }
  button.sample:hover { background: transparent; color: var(--gold-hi); }
  .mode { color: var(--dim); display: flex; gap: 0.6rem; align-items: center; margin-top: 0.75rem; font-size: var(--t-1); min-height: 44px; }
  .mode input { width: 1.1rem; height: 1.1rem; margin: 0; flex: none; accent-color: var(--gold); }
  .trail { margin-top: 2rem; padding-top: 1.5rem; border-top: 1px solid var(--line); }
  .trail h2 { font: 700 var(--t-1)/1 "Archivo"; font-stretch: 125%; color: var(--dim); margin: 0 0 0.75rem; text-transform: uppercase; letter-spacing: 0.08em; }
  ol.steps { list-style: none; margin: 0; padding: 0; font-size: 0.9rem; line-height: 1.35; }
  ol.steps li { display: grid; grid-template-columns: 1.4rem 1fr; gap: 0.5rem; padding: 0.4rem 0; }
  ol.steps li .ic { color: var(--gold); width: 1.1rem; height: 1.1rem; margin-top: 0.06rem; }
  ol.steps li.tool .ic { color: var(--ok); }
  ol.steps li.fail .ic, ol.steps li.warn .ic { color: var(--problem); }
  ol.steps li.note .ic { color: var(--dim); }
  ol.steps .sub { display: block; color: var(--dim); overflow-wrap: anywhere; }
  .totals { padding-top: 0.75rem; margin-top: 0.5rem; border-top: 1px solid var(--line); color: var(--dim); font-size: var(--t-1); }
  /* the door stays in view while the trail grows under the form (desktop) */
  .stage { min-width: 0; container-type: inline-size; position: sticky; top: 2rem; }
  iframe { width: 100%; height: 60rem; border: 0; display: block; background: var(--door); }
  /* before a check: the bare door, glass unlettered */
  .placeholder { background: var(--door); padding: clamp(0.75rem, 3cqw, 2rem); padding-inline: calc(max(0px, (100cqw - 44rem) / 2) + clamp(0.75rem, 3cqw, 2rem)); }
  .placeholder div { background: var(--glass); min-height: 30rem; display: grid; place-items: center; text-align: center; color: var(--dim); padding: 2rem; box-shadow: inset 0 0 0 6px #132a21; }
  .placeholder p { margin: 0; font: 600 var(--t1)/1.3 "Archivo"; font-stretch: 112%; padding: 0.6rem 1rem; border: 1.5px dashed rgb(149 168 158 / 0.5); }
  .placeholder.busy p { animation: knock 1.2s var(--ease) infinite; }
  @keyframes knock { 0%, 60%, 100% { opacity: 1; } 30% { opacity: 0.45; } }
  .error { color: var(--problem) !important; border-color: var(--problem) !important; }
  .about { color: var(--dim); font-size: var(--t-1); margin-top: 2rem; }
  @media (max-width: 56rem) { .stage { position: static; } .wrap { grid-template-columns: 1fr; grid-template-areas: "intro" "stage" "side"; row-gap: 2rem; } .mark { margin-bottom: 1.5rem; } .placeholder div { min-height: 16rem; } }
  @media (prefers-reduced-motion: reduce) { .placeholder.busy p { animation: none; opacity: 0.7; } button { transition: none; } }
</style>
</head>
<body>
${ICONS}
<main class="wrap">
  <div class="intro">
    <p class="mark"><svg class="ic"><use href="#i-door"/></svg>Front Door</p>
    <h1>See your website like a new customer.</h1>
    <form id="f">
      <label class="visually-hidden" for="url">Website address</label>
      <input id="url" name="url" type="text" inputmode="url" autocomplete="url" placeholder="yourshop.com" required>
      <button id="go" type="submit"><svg class="ic"><use href="#i-door"/></svg>Knock</button>
    </form>
    <div class="samples"><span>Or try</span>${samples}</div>
    <label class="mode"><input type="checkbox" id="raw"> Naive raw-HTML tools</label>
  </div>
  <section class="stage" aria-label="Scorecard">
    <div class="placeholder" id="placeholder"><div><p id="ph-text">Knock on a site to letter its door.</p></div></div>
    <iframe id="report" title="Scorecard" hidden></iframe>
  </section>
  <div class="side">
    <section class="trail" aria-labelledby="steps-h" id="trail" hidden>
      <h2 id="steps-h">Agent trail</h2>
      <ol class="steps" id="steps" aria-live="polite"></ol>
      <div class="totals" id="totals" hidden></div>
    </section>
    <p class="about">Every model and tool call is traced in Sentry.</p>
  </div>
</main>
<style>.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }</style>
<script src="/motion.js"></script>
<script>
const $ = (id) => document.getElementById(id);
let replayEvents = ${replay ? scriptJson(replay) : 'null'};
const steps = $('steps'), totals = $('totals'), go = $('go'), frame = $('report'), placeholder = $('placeholder'), ph = $('ph-text');
let source;
const n = (v) => v.toLocaleString('en-US');
const ICON = { chat: 'chat', tool: 'globe', fail: 'x', warn: 'alert', note: 'flag' };
// Motion (MIT): each step settles into the trail on a spring, a few at a time when they arrive
// together (adapted from Magic UI's Animated List, MIT); the Knock button raps the glass.
// With reduced motion steps just appear and the glass stays still.
const still = matchMedia('(prefers-reduced-motion: reduce)');
const M = window.Motion;
let queued = 0;
function enter(li) {
  if (!M || still.matches) return;
  const delay = Math.min(queued++, 12) * 0.05;
  queueMicrotask(() => setTimeout(() => { queued = 0; }, 0));
  M.animate(li, { opacity: [0, 1], transform: ['translateY(-0.5rem)', 'translateY(0)'] }, { type: M.spring, stiffness: 380, damping: 30, delay });
}
function knock() {
  if (!M || still.matches) return;
  M.animate(placeholder.firstElementChild, { transform: ['translateX(0)', 'translateX(-4px)', 'translateX(3px)', 'translateX(-2px)', 'translateX(0)'] }, { duration: 0.32, ease: 'ease-out' });
}
function add(cls, main, sub) {
  $('trail').hidden = false;
  const li = document.createElement('li');
  li.className = cls;
  li.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-' + (ICON[cls] || 'globe') + '"/></svg>';
  const text = document.createElement('span');
  text.textContent = main;
  if (sub) { const s = document.createElement('span'); s.className = 'sub'; s.textContent = sub; text.append(s); }
  li.append(text);
  steps.append(li);
  enter(li);
}
function showPlaceholder(text, cls) {
  frame.hidden = true;
  placeholder.hidden = false;
  placeholder.className = 'placeholder' + (cls === 'busy' ? ' busy' : '');
  ph.textContent = text;
  ph.classList.toggle('error', cls === 'error');
}
function run(url) {
  if (source) source.close();
  steps.textContent = '';
  totals.hidden = true;
  showPlaceholder('Knocking...', 'busy');
  knock();
  go.disabled = true;
  const mode = $('raw').checked ? 'raw' : 'lean';
  const state = { tokens: 0, cached: 0, calls: 0, tools: 0 };
  handlers = makeHandlers(state);
  if (replayEvents) { replayEvents.forEach((e) => handlers[e.event](e.data)); replayEvents = null; return; }
  source = new EventSource('/api/check?url=' + encodeURIComponent(url) + '&mode=' + mode);
  for (const name of ['start', 'step', 'done', 'failed']) source.addEventListener(name, (e) => handlers[name](JSON.parse(e.data)));
  source.onerror = () => { if (go.disabled) { showPlaceholder('Lost the connection to the agent.', 'error'); finish(); } };
}
let handlers;
let origin = '';
const short = (u) => (origin && u.startsWith(origin) ? u.slice(origin.length) || '/' : u);
// The scorecard is as tall as its door: size the frame to it once it loads.
const fit = () => { try { const m = frame.contentDocument.querySelector('main'); if (m) frame.style.height = Math.ceil(m.getBoundingClientRect().height) + 'px'; } catch {} };
frame.addEventListener('load', fit);
addEventListener('resize', fit);
function makeHandlers(st) {
  return {
  start: (d) => { origin = (() => { try { return new URL(d.site).origin; } catch { return ''; } })(); add('note', 'Opening ' + d.label, d.model + ', ' + d.mode + ' tools'); },
  step: (d) => {
    if (d.kind === 'chat') {
      st.calls++; st.tokens += d.inputTokens + d.outputTokens; st.cached += d.cacheRead;
      add('chat', 'Model call ' + d.turn, n(d.inputTokens) + ' tokens in' + (d.cacheRead ? ' (' + n(d.cacheRead) + ' cached)' : '') + ', ' + n(d.outputTokens) + ' out, ' + (d.ms / 1000).toFixed(1) + ' s');
    } else {
      st.tools++;
      add(!d.ok ? 'fail' : /^Dead/.test(d.summary) ? 'warn' : 'tool', d.name + (d.url ? ' ' + short(d.url) : ''), d.summary);
    }
    totals.hidden = false;
    totals.textContent = st.calls + ' model calls, ' + st.tools + ' tool calls, ' + n(st.tokens) + ' tokens' + (st.cached ? ', ' + n(st.cached) + ' from cache' : '');
  },
  done: (d) => {
    frame.srcdoc = d.html;
    frame.hidden = false;
    placeholder.hidden = true;
    totals.textContent += ', ' + (d.ms / 1000).toFixed(1) + ' s. Score ' + d.score + '.';
    finish();
  },
  failed: (d) => {
    showPlaceholder(d.error, 'error');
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

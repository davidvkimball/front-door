// Check websites the way a new customer would, and trace every step to Sentry.
//
//   pnpm check                          # the three fixture sites (served locally)
//   pnpm check https://example.com/     # a real site (example.com works too)
//   FRONT_DOOR_TOOLS=raw pnpm check     # the naive raw-HTML tools, to reproduce the before trace
//
// Environment: ANTHROPIC_API_KEY (without it a scripted model stands in), SENTRY_DSN (without it
// nothing is sent), CLAUDE_MODEL (default claude-sonnet-5-5), FRONT_DOOR_TOOLS (lean or raw).
import Anthropic from '@anthropic-ai/sdk';
import * as Sentry from '@sentry/node';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { checkSite, DEFAULT_MODEL, type AgentEvent, type ModelClient, type RunResult } from '../src/agent.ts';
import { startFixtures } from '../src/fixtures.ts';
import { ScriptedClient } from '../src/scripted.ts';
import { renderReport, slug } from '../src/report.ts';

const mode = process.env.FRONT_DOOR_TOOLS === 'raw' ? 'raw' : 'lean';
const key = process.env.ANTHROPIC_API_KEY;
const client: ModelClient = key ? (new Anthropic({ apiKey: key }) as unknown as ModelClient) : new ScriptedClient();
const model = key ? (process.env.CLAUDE_MODEL ?? DEFAULT_MODEL) : 'scripted';
// "example.com" or "example.com/shop" mean https://example.com/...
const args = process.argv.slice(2).filter((a) => !a.startsWith('-')).map((a) => (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(a) ? a : `https://${a}`));
const fixtures = args.length ? undefined : await startFixtures();
const sites = args.length ? args : Object.values(fixtures!.urls);

if (!key) console.log('No ANTHROPIC_API_KEY: a scripted model stands in (token counts are estimates).');
if (!process.env.SENTRY_DSN) console.log('No SENTRY_DSN: traces are not sent anywhere.');
console.log(`Tools: ${mode}. Model: ${model}.\n`);

const runs: (RunResult & { mode: string; model: string; at: string })[] = [];
try {
  mkdirSync('reports', { recursive: true });
  const stamp = Date.now().toString(36);
  for (const site of sites) {
    const label = fixtures ? (Object.entries(fixtures.urls).find(([, u]) => u === site)?.[0] ?? site) : site;
    const conversationId = `check-${slug(label)}-${stamp}`;
    console.log(`${label} (conversation ${conversationId})`);
    // One line per model call and tool call: the same steps Sentry records as chat and execute_tool spans.
    const onEvent = (e: AgentEvent) =>
      console.log(
        e.kind === 'chat'
          ? `  chat ${e.turn}: ${e.inputTokens.toLocaleString('en-US')} in (${e.cacheRead.toLocaleString('en-US')} cached), ${e.outputTokens.toLocaleString('en-US')} out, ${e.stop}, ${(e.ms / 1000).toFixed(1)} s`
          : `  ${e.name}${e.url ? ` ${e.url}` : ''}: ${e.ok ? '' : 'FAILED '}${e.summary}, ${e.ms} ms`,
      );
    const r = await checkSite(site, { client, model, mode, conversationId, onEvent });
    runs.push({ ...r, site: label, mode, model, at: new Date().toISOString() });
    const toolErrors = r.toolCalls.filter((t) => !t.ok).length;
    console.log(`${label}: ${r.report ? `score ${r.report.score}` : `FAILED: ${r.error}`}`);
    console.log(`  ${r.turns} model calls, ${r.toolCalls.length} tool calls (${toolErrors} failed), ${r.pages.length} pages, ${r.tokens.input.toLocaleString('en-US')} tokens in (${r.tokens.cacheRead.toLocaleString('en-US')} from cache), ${r.tokens.output.toLocaleString('en-US')} out, ${(r.ms / 1000).toFixed(1)} s`);
    if (r.report) {
      for (const q of r.report.questions) console.log(`  ${q.found ? 'found ' : 'MISSING'} ${q.question}: ${q.answer || '-'}${q.problem ? ` (${q.problem})` : ''}`);
      writeFileSync(`reports/${slug(label)}.html`, renderReport(r.report, label, r));
    }
    console.log();
  }
} finally {
  // Every run is appended, so before and after can be compared from one file.
  if (runs.length) {
    const log = 'reports/runs.json';
    let all: unknown[] = [];
    try {
      const old = existsSync(log) ? JSON.parse(readFileSync(log, 'utf8')) : [];
      all = Array.isArray(old) ? old : [];
    } catch {
      console.log(`${log} was not readable; starting it again.`);
    }
    writeFileSync(log, JSON.stringify([...all, ...runs.map(({ pages, toolCalls, report, ...rest }) => ({ ...rest, pages: pages.length, toolCalls: toolCalls.length, toolErrors: toolCalls.filter((t) => !t.ok).length, score: report?.score }))], null, 2));
    console.log('Reports in reports/ (one page per site, runs.json for totals).');
  }
  await Sentry.flush(5000);
  await fixtures?.close();
}
if (!runs.length || runs.every((r) => !r.report)) process.exitCode = 1;

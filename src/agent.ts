// Front Door: one agent, three tools, one job. It visits a small business website as a first-time
// customer and answers five questions: when are you open, how do I reach you, where are you, what
// does it cost, how do I book or order. Then it reports what got in the way and how to fix it.
//
// Every step is traced to Sentry with the gen_ai conventions: one invoke_agent span per run, a chat
// span per model call (model, tokens, finish reason, messages), and an execute_tool span per tool
// call (arguments, result, error status). Without Sentry.init the spans cost nothing.
import * as Sentry from '@sentry/node';
import { runTool, TOOL_DEFINITIONS, ToolError, type ToolContext, type ToolMode } from './tools.ts';

export const AGENT_NAME = 'front-door';
export const DEFAULT_MODEL = 'claude-sonnet-5-5';
export const MAX_TURNS = 14;
/** Room for a full report (five findings and five fixes in plain words) without being cut off. */
export const MAX_TOKENS = 4096;

/** The slice of the Anthropic client the agent uses, so tests can stand in for it. */
export interface ModelClient {
  messages: { create(params: CreateParams): Promise<ModelReply> };
}
export interface CreateParams {
  model: string;
  max_tokens: number;
  system: string;
  messages: Msg[];
  tools: typeof TOOL_DEFINITIONS;
}
export type Block = (
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }
  // Claude can think before answering (it did on the 86,000-token raw Harbor page). These blocks
  // must go back to the API unchanged with the rest of the turn.
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'redacted_thinking'; data: string }
) & { cache_control?: { type: 'ephemeral' } };
export interface Msg {
  role: 'user' | 'assistant';
  content: string | Block[];
}
export interface ModelReply {
  id?: string;
  model: string;
  stop_reason: string | null;
  content: Block[];
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null; output_tokens_details?: { thinking_tokens?: number | null } | null };
}

export interface Finding {
  question: 'hours' | 'contact' | 'location' | 'prices' | 'booking';
  found: boolean;
  answer: string;
  page?: string;
  problem: string;
}
export interface Report {
  business: string;
  score: number;
  questions: Finding[];
  fixes: { fix: string; why: string }[];
}
export interface RunResult {
  site: string;
  report?: Report;
  error?: string;
  turns: number;
  toolCalls: { name: string; ok: boolean; ms: number; resultChars: number }[];
  tokens: { input: number; output: number; cacheRead: number };
  ms: number;
  pages: string[];
}

export const SYSTEM = `You are a first-time customer visiting a small business website. You want five things: the opening hours, how to contact them, where they are, what things cost, and how to book or order.
Start at the address you are given and follow links the way a person would. Use fetch_page to read a page and check_link to test a booking, ordering, form or map link without reading it.
Notice what a real customer would trip on: hours that disagree between pages, hours or prices only inside an image, a phone number you cannot tap, a booking link that is dead, a form you have to print or fax.
Be quick: open only the pages you need, usually three or four. When you know enough, call report once. Write answers and fixes in plain words for the owner, who is not technical.`;

const json = (v: unknown) => JSON.stringify(v);

/**
 * Span attributes are capped so a raw-HTML run (120,000 characters a page, resent every call)
 * still reaches Sentry: oversized spans risk being cut or dropped at ingest. Token counts on the
 * spans are always the API's real numbers; only the recorded text is shortened, and says so.
 */
export const ATTR_TEXT_LIMIT = 4_000;
export const clip = (text: string, limit = ATTR_TEXT_LIMIT) => (text.length <= limit ? text : `${text.slice(0, limit)} [... ${(text.length - limit).toLocaleString('en-US')} more characters not recorded]`);
const SYSTEM_JSON = json([{ type: 'text', content: SYSTEM }]);

/** Messages in Sentry's gen_ai format: {role, parts:[...]} with text, tool_call and tool_call_response parts. */
export function toSentryMessages(msgs: Msg[], names: Map<string, string>): unknown[] {
  return msgs.map((m) => {
    if (typeof m.content === 'string') return { role: m.role, parts: [{ type: 'text', content: m.content }] };
    const toolResults = m.content.filter((b) => b.type === 'tool_result');
    return {
      role: toolResults.length && toolResults.length === m.content.length ? 'tool' : m.role,
      parts: m.content.map((b) => {
        switch (b.type) {
          case 'text':
            return { type: 'text', content: b.text };
          case 'tool_use':
            return { type: 'tool_call', id: b.id, name: b.name, arguments: json(b.input) };
          case 'tool_result':
            return { type: 'tool_call_response', id: b.tool_use_id, name: names.get(b.tool_use_id) ?? '', content: clip(b.content) };
          case 'thinking':
            return { type: 'reasoning', content: clip(b.thinking) };
          case 'redacted_thinking':
            return { type: 'reasoning', content: '(redacted)' };
          default:
            // A block type this code does not know yet: record its name rather than crash the run.
            return { type: String((b as { type?: unknown }).type ?? 'unknown') };
        }
      }),
    };
  });
}

/**
 * Mark the end of the conversation so far as a prompt-cache breakpoint. Each model call resends
 * every page read before it; with the mark, the next call reads that prefix from the cache (shown
 * on the chat span as gen_ai.usage.cache_read.input_tokens) instead of paying for it again.
 * Returns a copy: the agent's own history stays unmarked, so only one breakpoint is ever sent.
 */
export function withCacheMark(msgs: Msg[]): Msg[] {
  if (!msgs.length) return msgs;
  const last = msgs[msgs.length - 1];
  const blocks: Block[] = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content;
  if (!blocks.length) return msgs;
  const marked = blocks.map((b, i) => (i === blocks.length - 1 ? { ...b, cache_control: { type: 'ephemeral' as const } } : b));
  return [...msgs.slice(0, -1), { role: last.role, content: marked }];
}

/** Input tokens as Sentry wants them: the total, cache reads and writes included. */
export const totalInput = (u: ModelReply['usage']) => u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);

export interface RunOptions {
  client: ModelClient;
  model?: string;
  mode?: ToolMode;
  maxPages?: number;
  fetch?: typeof fetch;
  /** Groups runs in Sentry's Conversations view (one per site check). */
  conversationId?: string;
  /** Called after every model call and tool call, for a live view of the run. */
  onEvent?: (e: AgentEvent) => void;
}

export type AgentEvent =
  | { kind: 'chat'; turn: number; inputTokens: number; outputTokens: number; cacheRead: number; ms: number; stop: string }
  | { kind: 'tool'; name: string; url?: string; ok: boolean; ms: number; summary: string };

/** Check one site. Never throws: a failed run comes back with `error` set (and an errored span). */
export async function checkSite(site: string, opts: RunOptions): Promise<RunResult> {
  const model = opts.model ?? DEFAULT_MODEL;
  const mode = opts.mode ?? 'lean';
  const started = Date.now();
  const ctx: ToolContext = { mode, fetched: [], maxPages: opts.maxPages ?? 8, fetch: opts.fetch ?? fetch, base: site };
  const result: RunResult = { site, turns: 0, toolCalls: [], tokens: { input: 0, output: 0, cacheRead: 0 }, ms: 0, pages: ctx.fetched };
  const first = `Check this business website as a new customer: ${site}`;
  const messages: Msg[] = [{ role: 'user', content: first }];
  const names = new Map<string, string>();

  return Sentry.withIsolationScope(() => {
    if (opts.conversationId) Sentry.setConversationId(opts.conversationId);
    return Sentry.startSpan(
      {
        op: 'gen_ai.invoke_agent',
        name: `invoke_agent ${AGENT_NAME}`,
        attributes: {
          'gen_ai.operation.name': 'invoke_agent',
          'gen_ai.provider.name': 'anthropic',
          'gen_ai.request.model': model,
          'gen_ai.agent.name': AGENT_NAME,
          'gen_ai.system_instructions': SYSTEM_JSON,
          'gen_ai.tool.definitions': json(TOOL_DEFINITIONS),
          'gen_ai.input.messages': json([{ role: 'user', parts: [{ type: 'text', content: first }] }]),
          'front_door.site': site,
          'front_door.tool_mode': mode,
        },
      },
      async (agentSpan) => {
        try {
          while (result.turns < MAX_TURNS && !result.report) {
            result.turns++;
            const t0 = Date.now();
            const reply = await chat(opts.client, model, messages, names, result);
            opts.onEvent?.({ kind: 'chat', turn: result.turns, inputTokens: totalInput(reply.usage), outputTokens: reply.usage.output_tokens, cacheRead: reply.usage.cache_read_input_tokens ?? 0, ms: Date.now() - t0, stop: reply.stop_reason ?? 'unknown' });
            // The API rejects an empty assistant turn in the history, so an empty reply is kept as a short note.
            messages.push({ role: 'assistant', content: reply.content.length ? reply.content : [{ type: 'text', text: '(no reply)' }] });
            const calls = reply.content.filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use');
            if (reply.stop_reason === 'max_tokens' && calls.length) {
              // A tool call cut off at the token limit may be missing half its input: run none of them.
              for (const call of calls) names.set(call.id, call.name);
              messages.push({ role: 'user', content: calls.map((c): Block => ({ type: 'tool_result', tool_use_id: c.id, content: 'Your reply was cut off at the length limit. Make the call again, shorter.', is_error: true })) });
              continue;
            }
            if (!calls.length) {
              // The model stopped without reporting: ask once more, plainly.
              messages.push({ role: 'user', content: 'Call the report tool now with what you found.' });
              continue;
            }
            const results: Block[] = [];
            for (const call of calls) {
              names.set(call.id, call.name);
              const out = await tool(call, ctx, result, site);
              results.push(out);
              const last = result.toolCalls.at(-1);
              if (opts.onEvent && last) opts.onEvent({ kind: 'tool', name: call.name, ...(typeof call.input.url === 'string' ? { url: call.input.url } : {}), ok: last.ok, ms: last.ms, summary: summarize(call.name, out.type === 'tool_result' ? out.content : '', last.ok) });
            }
            messages.push({ role: 'user', content: results });
          }
          if (!result.report) throw new Error(`No report after ${MAX_TURNS} model calls.`);
          agentSpan.setAttribute('gen_ai.output.messages', json([{ role: 'assistant', parts: [{ type: 'text', content: json(result.report) }] }]));
          agentSpan.setAttribute('front_door.score', result.report.score);
        } catch (e) {
          result.error = e instanceof Error ? e.message : String(e);
          agentSpan.setStatus({ code: 2, message: 'internal_error' });
          agentSpan.setAttribute('error.type', e instanceof Error ? e.name : 'Error');
          Sentry.captureException(e);
        }
        result.ms = Date.now() - started;
        agentSpan.setAttributes({
          'gen_ai.usage.input_tokens': result.tokens.input,
          'gen_ai.usage.output_tokens': result.tokens.output,
          'gen_ai.usage.cache_read.input_tokens': result.tokens.cacheRead,
          'gen_ai.usage.total_tokens': result.tokens.input + result.tokens.output,
          'front_door.turns': result.turns,
          'front_door.pages': ctx.fetched.length,
        });
        return result;
      },
    );
  });
}

async function chat(client: ModelClient, model: string, messages: Msg[], names: Map<string, string>, result: RunResult): Promise<ModelReply> {
  return Sentry.startSpan(
    {
      op: 'gen_ai.chat',
      name: `chat ${model}`,
      attributes: {
        'gen_ai.operation.name': 'chat',
        'gen_ai.provider.name': 'anthropic',
        'gen_ai.request.model': model,
        'gen_ai.agent.name': AGENT_NAME,
        'gen_ai.request.max_tokens': MAX_TOKENS,
        'gen_ai.system_instructions': SYSTEM_JSON,
        'gen_ai.input.messages': json(toSentryMessages(messages, names)),
      },
    },
    async (span) => {
      const reply = await client.messages.create({ model, max_tokens: MAX_TOKENS, system: SYSTEM, messages: withCacheMark(messages), tools: TOOL_DEFINITIONS });
      const input = totalInput(reply.usage);
      result.tokens.input += input;
      result.tokens.output += reply.usage.output_tokens;
      result.tokens.cacheRead += reply.usage.cache_read_input_tokens ?? 0;
      span.setAttributes({
        'gen_ai.response.model': reply.model,
        ...(reply.id ? { 'gen_ai.response.id': reply.id } : {}),
        'gen_ai.response.finish_reasons': json([reply.stop_reason ?? 'unknown']),
        'gen_ai.usage.input_tokens': input,
        'gen_ai.usage.output_tokens': reply.usage.output_tokens,
        'gen_ai.usage.cache_read.input_tokens': reply.usage.cache_read_input_tokens ?? 0,
        'gen_ai.usage.cache_creation.input_tokens': reply.usage.cache_creation_input_tokens ?? 0,
        'gen_ai.usage.output_tokens.reasoning': reply.usage.output_tokens_details?.thinking_tokens ?? 0,
        'gen_ai.usage.total_tokens': input + reply.usage.output_tokens,
        'gen_ai.output.messages': json(toSentryMessages([{ role: 'assistant', content: reply.content }], names)),
      });
      return reply;
    },
  );
}

async function tool(call: Extract<Block, { type: 'tool_use' }>, ctx: ToolContext, result: RunResult, site: string): Promise<Block> {
  const def = TOOL_DEFINITIONS.find((t) => t.name === call.name);
  return Sentry.startSpan(
    {
      op: 'gen_ai.execute_tool',
      name: `execute_tool ${call.name}`,
      attributes: {
        'gen_ai.operation.name': 'execute_tool',
        'gen_ai.tool.name': call.name,
        'gen_ai.agent.name': AGENT_NAME,
        'gen_ai.tool.call.id': call.id,
        'gen_ai.tool.call.arguments': json(call.input),
        ...(def ? { 'gen_ai.tool.description': def.description } : {}),
      },
    },
    async (span) => {
      const t0 = Date.now();
      try {
        let out: string;
        if (call.name === 'report') {
          // The report is a tool call too, so a malformed one shows up red in Tool Errors.
          const report = toReport(call.input, site);
          if (!report) throw new ToolError('The report needs business, score, questions (hours, contact, location, prices, booking) and fixes.');
          result.report = report;
          out = 'Report received.';
        } else out = await runTool(call.name, call.input, ctx);
        result.toolCalls.push({ name: call.name, ok: true, ms: Date.now() - t0, resultChars: out.length });
        span.setAttributes({ 'gen_ai.tool.call.result': clip(out, 8_000), 'front_door.result_chars': out.length });
        if (call.name === 'check_link') {
          // A dead link is a successful tool call (a finding), so the span stays green. These
          // attributes make dead links searchable in Sentry, by release, without opening each span.
          try {
            const r = JSON.parse(out) as { works?: boolean; status?: number; error?: string };
            span.setAttributes({ 'front_door.link_works': r.works === true, ...(r.status ? { 'front_door.link_status': r.status } : {}), ...(r.error ? { 'front_door.link_error': r.error } : {}) });
          } catch {
            // not JSON: nothing to add
          }
        }
        return { type: 'tool_result', tool_use_id: call.id, content: out };
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        result.toolCalls.push({ name: call.name, ok: false, ms: Date.now() - t0, resultChars: message.length });
        span.setStatus({ code: 2, message: 'internal_error' });
        span.setAttributes({ 'error.type': e instanceof ToolError ? 'ToolError' : e instanceof Error ? e.name : 'Error', 'gen_ai.tool.call.result': message });
        // The model sees the error and can try again; the span stays red in Sentry's Tool Errors.
        return { type: 'tool_result', tool_use_id: call.id, content: message, is_error: true };
      }
    },
  );
}

/** One line for the live view: what a tool call found. */
export function summarize(name: string, content: string, ok: boolean): string {
  if (!ok) return content.slice(0, 160);
  if (name === 'report') return 'Report written.';
  try {
    const r = JSON.parse(content) as Record<string, unknown>;
    if (name === 'check_link') return r.works ? `Works${r.status ? ` (${r.status})` : ''}` : `Dead: ${String(r.status ?? r.error ?? 'no answer')}`;
    if (typeof r.note === 'string') return `${r.status ?? ''} ${r.note}`.trim();
    if (typeof r.html === 'string') return `${r.status}: ${r.html.length.toLocaleString('en-US')} characters of raw HTML`;
    if (typeof r.text === 'string') return `${r.status}: "${String(r.title || 'untitled')}", ${r.text.length.toLocaleString('en-US')} characters of text, ${Array.isArray(r.links) ? r.links.length : 0} links`;
  } catch {
    // not JSON: fall through
  }
  return content.slice(0, 160);
}

const QUESTIONS = ['hours', 'contact', 'location', 'prices', 'booking'] as const;
const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Validate the model's report; undefined when it is missing a required part. */
export function toReport(input: Record<string, unknown>, site: string): Report | undefined {
  const score = Number(input.score);
  if (!Array.isArray(input.questions) || !Array.isArray(input.fixes) || !Number.isFinite(score)) return undefined;
  const questions: Finding[] = [];
  for (const q of input.questions as Record<string, unknown>[]) {
    const question = QUESTIONS.find((k) => k === s(q?.question));
    if (!question || questions.some((x) => x.question === question)) continue;
    questions.push({ question, found: q.found === true, answer: s(q.answer), ...(s(q.page) ? { page: s(q.page) } : {}), problem: s(q.problem) });
  }
  if (!questions.length) return undefined;
  const fixes = (input.fixes as Record<string, unknown>[]).map((f) => ({ fix: s(f?.fix), why: s(f?.why) })).filter((f) => f.fix).slice(0, 5);
  return { business: s(input.business) || site, score: Math.max(0, Math.min(100, Math.round(score))), questions, fixes };
}

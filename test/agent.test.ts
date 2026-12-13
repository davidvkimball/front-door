// The agent loop and its Sentry traces, checked against what the SDK actually sends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Sentry from '@sentry/node';
import { checkSite, toReport, toSentryMessages, totalInput, type CreateParams, type ModelClient, type ModelReply } from '../src/agent.ts';
import { ScriptedClient } from '../src/scripted.ts';
import { SITES, startFixtures } from '../src/fixtures.ts';
import { renderReport } from '../src/report.ts';

type SpanItem = { name: string; status: string; span_id: string; parent_span_id?: string; attributes: Record<string, { value: unknown }> };
const sent: SpanItem[] = [];
Sentry.init({
  dsn: 'https://public@o0.ingest.sentry.io/0',
  tracesSampleRate: 1,
  transport: () => ({
    send: async (env: unknown) => {
      for (const [, payload] of (env as [unknown, [unknown, { items?: SpanItem[] }][]])[1]) sent.push(...(payload.items ?? []));
      return {};
    },
    flush: async () => true,
  }),
});
const attr = (s: SpanItem, k: string) => s.attributes[k]?.value;
const spans = async () => {
  await Sentry.flush(2000);
  const out = [...sent];
  sent.length = 0;
  return out;
};

test('every fixture site gets a full report in both tool modes (scripted model)', async () => {
  const f = await startFixtures();
  try {
    for (const mode of ['lean', 'raw'] as const) {
      for (const site of SITES) {
        const r = await checkSite(f.urls[site], { client: new ScriptedClient(), model: 'scripted', mode });
        assert.ok(r.report, `${mode} ${site}: ${r.error}`);
        assert.equal(r.report.questions.length, 5);
        assert.ok(r.tokens.input > 0 && r.turns >= 2);
        assert.match(renderReport(r.report, site, r), /class="sign/);
      }
    }
    // What the traces should show between the two versions, on the same sites.
    const harborRaw = await checkSite(f.urls.harbor, { client: new ScriptedClient(), model: 'scripted', mode: 'raw' });
    const harborLean = await checkSite(f.urls.harbor, { client: new ScriptedClient(), model: 'scripted', mode: 'lean' });
    assert.ok(harborRaw.tokens.input > 5 * harborLean.tokens.input, `raw ${harborRaw.tokens.input} vs lean ${harborLean.tokens.input}`);
    assert.equal(harborRaw.report!.questions.find((q) => q.question === 'contact')!.found, false, 'raw HTML hid the phone number');
    assert.equal(harborLean.report!.questions.find((q) => q.question === 'booking')!.found, false, 'lean finds the dead booking link');
    const juniperRaw = await checkSite(f.urls.juniper, { client: new ScriptedClient(), model: 'scripted', mode: 'raw' });
    assert.ok(juniperRaw.report!.questions.find((q) => q.question === 'booking')!.problem.includes('Invalid URL'), 'the raw version blamed the dentist for its own bug');
  } finally {
    await f.close();
  }
  await spans();
});

test('a run sends one invoke_agent span with chat and execute_tool children, tokens and a conversation id', async () => {
  const f = await startFixtures();
  await spans();
  try {
    const r = await checkSite(f.urls.kettle, { client: new ScriptedClient(), model: 'scripted', conversationId: 'check-kettle-test' });
    const all = await spans();
    const agent = all.filter((s) => attr(s, 'sentry.op') === 'gen_ai.invoke_agent');
    assert.equal(agent.length, 1);
    assert.equal(agent[0].name, 'invoke_agent front-door');
    assert.equal(attr(agent[0], 'gen_ai.agent.name'), 'front-door');
    assert.equal(attr(agent[0], 'gen_ai.usage.input_tokens'), r.tokens.input);
    const chats = all.filter((s) => attr(s, 'sentry.op') === 'gen_ai.chat');
    const tools = all.filter((s) => attr(s, 'sentry.op') === 'gen_ai.execute_tool');
    assert.equal(chats.length, r.turns);
    assert.equal(tools.length, r.toolCalls.length);
    for (const s of [...chats, ...tools]) {
      assert.equal(s.parent_span_id, agent[0].span_id, `${s.name} sits under the agent`);
      assert.equal(attr(s, 'gen_ai.conversation.id'), 'check-kettle-test');
    }
    for (const c of chats) {
      for (const k of ['gen_ai.request.model', 'gen_ai.response.model', 'gen_ai.usage.input_tokens', 'gen_ai.usage.output_tokens', 'gen_ai.input.messages', 'gen_ai.output.messages']) assert.ok(attr(c, k) !== undefined, `${k} on chat span`);
    }
    assert.equal(chats.reduce((n, c) => n + Number(attr(c, 'gen_ai.usage.input_tokens')), 0), r.tokens.input);
    assert.deepEqual(tools.map((t) => attr(t, 'gen_ai.tool.name')), ['fetch_page', 'fetch_page', 'check_link', 'report']);
    assert.match(String(attr(tools[0], 'gen_ai.tool.call.result')), /Every day, 7 AM to 3 PM/);
    const link = tools.find((t) => attr(t, 'gen_ai.tool.name') === 'check_link')!;
    assert.equal(link.status, 'ok', 'a dead link is a finding, so the span stays green');
    assert.equal(attr(link, 'front_door.link_works'), false);
    assert.match(String(attr(link, 'front_door.link_error')), /EAI_AGAIN|ENOTFOUND|getaddrinfo|fetch failed/);
    // The outgoing request sits under its tool span, so a slow site shows up as a slow tool.
    const gets = all.filter((s) => String(attr(s, 'sentry.op')).startsWith('http.client'));
    assert.ok(gets.some((g) => tools.some((t) => t.span_id === g.parent_span_id)));
  } finally {
    await f.close();
  }
});

test('a failed tool call is a red span with an error type, and the model sees the error', async () => {
  const f = await startFixtures();
  await spans();
  let seen = '';
  const client: ModelClient = {
    messages: {
      create: async (p: CreateParams): Promise<ModelReply> => {
        const last = p.messages.at(-1)!;
        const usage = { input_tokens: 100, output_tokens: 10 };
        if (p.messages.length === 1) return { model: 'm', stop_reason: 'tool_use', usage, content: [{ type: 'tool_use', id: 't1', name: 'fetch_page', input: { url: '/services' } }] };
        const res = typeof last.content === 'string' ? undefined : last.content[0];
        if (res?.type === 'tool_result') seen = `${res.is_error} ${res.content}`;
        return { model: 'm', stop_reason: 'tool_use', usage, content: [{ type: 'tool_use', id: 't2', name: 'report', input: { business: 'Harbor', score: 10, questions: [{ question: 'hours', found: false, answer: '', problem: 'x' }], fixes: [] } }] };
      },
    },
  };
  try {
    const r = await checkSite(f.urls.harbor, { client, model: 'm', mode: 'raw' });
    assert.equal(r.report?.score, 10);
    assert.match(seen, /^true Could not open \/services/);
    const tool = (await spans()).find((s) => attr(s, 'sentry.op') === 'gen_ai.execute_tool' && attr(s, 'gen_ai.tool.name') === 'fetch_page')!;
    assert.equal(tool.status, 'error');
    assert.equal(attr(tool, 'error.type'), 'ToolError');
  } finally {
    await f.close();
  }
});

test('a model that never reports ends the run with an error, not a hang', async () => {
  let calls = 0;
  const client: ModelClient = { messages: { create: async () => (calls++, { model: 'm', stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 5 }, content: [{ type: 'text', text: 'Looks fine to me.' }] }) } };
  await spans();
  const r = await checkSite('http://127.0.0.1:9/', { client, model: 'm' });
  assert.match(r.error ?? '', /No report after 14 model calls/);
  assert.equal(calls, 14);
  const agent = (await spans()).find((s) => attr(s, 'sentry.op') === 'gen_ai.invoke_agent')!;
  assert.equal(agent.status, 'error');
});

test('a model error is recorded and the run still returns', async () => {
  const client: ModelClient = { messages: { create: async () => { throw new Error('overloaded'); } } };
  const r = await checkSite('http://127.0.0.1:9/', { client, model: 'm' });
  assert.equal(r.error, 'overloaded');
  await spans();
});

test('long tool results are clipped on spans but counted in full', async () => {
  const { clip } = await import('../src/agent.ts');
  assert.equal(clip('abc', 5), 'abc');
  assert.equal(clip('abcdefgh', 3), 'abc [... 5 more characters not recorded]');
  const f = await startFixtures();
  await spans();
  try {
    await checkSite(f.urls.harbor, { client: new ScriptedClient(), model: 'scripted', mode: 'raw' });
    const all = await spans();
    const fetchSpan = all.find((s) => attr(s, 'gen_ai.tool.name') === 'fetch_page')!;
    assert.ok(String(attr(fetchSpan, 'gen_ai.tool.call.result')).length < 8_100);
    assert.ok(Number(attr(fetchSpan, 'front_door.result_chars')) > 120_000);
    for (const c of all.filter((s) => attr(s, 'sentry.op') === 'gen_ai.chat')) assert.ok(String(attr(c, 'gen_ai.input.messages')).length < 20_000);
  } finally {
    await f.close();
  }
});

test('helpers: report validation, token totals, Sentry message format', () => {
  assert.equal(toReport({ score: 50 }, 's'), undefined);
  const rep = toReport({ business: '', score: 140, questions: [{ question: 'hours', found: true, answer: '9 to 5' }, { question: 'hours', found: false }, { question: 'weather' }], fixes: [{ fix: 'a', why: 'b' }, { why: 'no fix' }] }, 'site');
  assert.deepEqual(rep, { business: 'site', score: 100, questions: [{ question: 'hours', found: true, answer: '9 to 5', problem: '' }], fixes: [{ fix: 'a', why: 'b' }] });
  assert.equal(totalInput({ input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 5, cache_creation_input_tokens: 2 }), 17);
  const msgs = toSentryMessages(
    [
      { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'fetch_page', input: { url: 'u' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] },
    ],
    new Map([['a', 'fetch_page']]),
  );
  assert.deepEqual(msgs, [
    { role: 'assistant', parts: [{ type: 'tool_call', id: 'a', name: 'fetch_page', arguments: '{"url":"u"}' }] },
    { role: 'tool', parts: [{ type: 'tool_call_response', id: 'a', name: 'fetch_page', content: 'ok' }] },
  ]);
  // The first real raw run crashed here: Claude thought before answering on the big Harbor page,
  // and the thinking block was read as a tool result with no content.
  const thought = toSentryMessages(
    [{ role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm', signature: 's' }, { type: 'redacted_thinking', data: 'x' }, { type: 'text', text: 'ok' }] }],
    new Map(),
  );
  assert.deepEqual(thought, [{ role: 'assistant', parts: [{ type: 'reasoning', content: 'hmm' }, { type: 'reasoning', content: '(redacted)' }, { type: 'text', content: 'ok' }] }]);
});

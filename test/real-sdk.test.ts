// The agent through the real Anthropic SDK, against a fake Messages API on localhost, with the same
// Sentry options real runs use. Checks the requests the SDK sends and the spans Sentry receives:
// exactly one chat span per model call (Sentry's own Anthropic integration is switched off).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import * as Sentry from '@sentry/node';
import { sentryOptions } from '../src/sentry-options.ts';

type SpanItem = { name: string; status: string; span_id: string; parent_span_id?: string; attributes: Record<string, { value: unknown }> };
const sent: SpanItem[] = [];
Sentry.init({
  ...sentryOptions(),
  dsn: 'https://public@o0.ingest.sentry.io/0',
  transport: () => ({
    send: async (env: unknown) => {
      for (const [, payload] of (env as [unknown, [unknown, { items?: SpanItem[] }][]])[1]) sent.push(...(payload.items ?? []));
      return {};
    },
    flush: async () => true,
  }),
});
// Imported after Sentry.init, as in a real run (instrument.ts is preloaded with --import).
const { default: Anthropic } = await import('@anthropic-ai/sdk');
const { checkSite, MAX_TOKENS } = await import('../src/agent.ts');
const { startFixtures } = await import('../src/fixtures.ts');

type Req = { model: string; max_tokens: number; messages: { role: string; content: string | Record<string, unknown>[] }[] };

test('a run through the real SDK: valid requests, one chat span per call, cache mark on the last block only', async () => {
  const f = await startFixtures();
  const requests: Req[] = [];
  const api = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const r = JSON.parse(body) as Req;
      requests.push(r);
      const n = requests.length;
      const content =
        n === 1
          ? [{ type: 'tool_use', id: 'toolu_1', name: 'fetch_page', input: { url: f.urls.kettle } }]
          : n === 2
            ? [] // an empty reply: the agent must not send an empty assistant turn back
            : n === 3
              ? [{ type: 'text', text: 'Here is my report.' }, { type: 'tool_use', id: 'toolu_2', name: 'report', input: { business: 'Kettle', score: 3 } }] // cut off
              : [{ type: 'tool_use', id: 'toolu_3', name: 'report', input: { business: 'Kettle & Crumb', score: 85, questions: [{ question: 'hours', found: true, answer: 'Every day, 7 AM to 3 PM.', problem: '' }], fixes: [] } }];
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          id: `msg_${n}`,
          type: 'message',
          role: 'assistant',
          model: r.model,
          content,
          stop_reason: n === 3 ? 'max_tokens' : content.length ? 'tool_use' : 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 1000 * n, output_tokens: 50, cache_read_input_tokens: n > 1 ? 400 : 0, cache_creation_input_tokens: 0 },
        }),
      );
    });
  });
  await new Promise<void>((ok) => api.listen(0, '127.0.0.1', ok));
  const port = (api.address() as { port: number }).port;
  sent.length = 0;
  try {
    const client = new Anthropic({ apiKey: 'test', baseURL: `http://127.0.0.1:${port}`, maxRetries: 0 });
    const r = await checkSite(f.urls.kettle, { client: client as never, model: 'claude-sonnet-5-5', conversationId: 'check-real-sdk' });
    assert.equal(r.error, undefined);
    assert.equal(r.report?.score, 85);
    assert.equal(requests.length, 4);
    for (const q of requests) {
      assert.equal(q.max_tokens, MAX_TOKENS);
      // Never an empty assistant turn in the history.
      assert.ok(q.messages.every((m) => m.role !== 'assistant' || (Array.isArray(m.content) && m.content.length > 0)));
      // Exactly one cache breakpoint, on the last block of the last message.
      const blocks = q.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []));
      assert.equal(blocks.filter((b) => b.cache_control).length, 1);
      const last = q.messages.at(-1)!.content as Record<string, unknown>[];
      assert.deepEqual(last.at(-1)!.cache_control, { type: 'ephemeral' });
    }
    // The cut-off report was not run: the model was told and called again.
    const afterCut = requests[3].messages.at(-1)!.content as Record<string, unknown>[];
    assert.equal(afterCut[0].tool_use_id, 'toolu_2');
    assert.equal(afterCut[0].is_error, true);
    assert.deepEqual(r.tokens, { input: 1000 + 2400 + 3400 + 4400, output: 200, cacheRead: 1200 });

    await Sentry.flush(2000);
    const chats = sent.filter((s) => s.attributes['sentry.op']?.value === 'gen_ai.chat');
    assert.equal(chats.length, 4, `one chat span per call, got ${chats.map((c) => c.attributes['sentry.origin']?.value).join(', ')}`);
    assert.ok(chats.every((c) => c.attributes['sentry.origin']?.value === 'manual'));
    assert.equal(chats[1].attributes['gen_ai.usage.cache_read.input_tokens']?.value, 400);
    assert.equal(chats[1].attributes['gen_ai.usage.input_tokens']?.value, 2400, 'input includes cache reads');
  } finally {
    await new Promise<void>((ok) => api.close(() => ok()));
    await f.close();
  }
});

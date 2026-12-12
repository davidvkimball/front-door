import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.ts';
import { startFixtures } from '../src/fixtures.ts';
import { ScriptedClient } from '../src/scripted.ts';

const events = (body: string) =>
  body
    .split('\n\n')
    .filter(Boolean)
    .map((chunk) => ({ event: /^event: (.*)$/m.exec(chunk)?.[1], data: JSON.parse(/^data: (.*)$/m.exec(chunk)?.[1] ?? 'null') }));

test('the web page streams each step and then the scorecard', async () => {
  const f = await startFixtures();
  const app = createApp({ client: new ScriptedClient(), model: 'scripted', samples: f.urls });
  await new Promise<void>((ok) => app.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(app.address() as { port: number }).port}`;
  try {
    const home = await (await fetch(`${base}/`)).text();
    assert.match(home, /See your website like a new customer/);
    assert.match(home, /Harbor Street Bikes/);
    assert.equal((await fetch(`${base}/favicon.svg`)).headers.get('content-type'), 'image/svg+xml');

    const res = await fetch(`${base}/api/check?url=${encodeURIComponent(f.urls.harbor)}`);
    assert.equal(res.headers.get('content-type'), 'text/event-stream');
    const ev = events(await res.text());
    assert.equal(ev[0].event, 'start');
    assert.equal(ev[0].data.label, 'harbor');
    const steps = ev.filter((e) => e.event === 'step');
    assert.ok(steps.some((s) => s.data.kind === 'chat' && s.data.inputTokens > 0));
    assert.ok(steps.some((s) => s.data.kind === 'tool' && s.data.name === 'check_link' && /Dead: 404/.test(s.data.summary)));
    assert.ok(steps.some((s) => s.data.kind === 'tool' && s.data.name === 'fetch_page' && /characters of text/.test(s.data.summary)));
    const done = ev.at(-1)!;
    assert.equal(done.event, 'done');
    assert.match(done.data.html, /Five questions every customer has/);

    const raw = events(await (await fetch(`${base}/api/check?mode=raw&url=${encodeURIComponent(f.urls.harbor)}`)).text());
    assert.ok(raw.some((e) => e.event === 'step' && /characters of raw HTML/.test(e.data.summary ?? '')));

    const bad = events(await (await fetch(`${base}/api/check?url=${encodeURIComponent('ftp://x')}`)).text());
    assert.deepEqual(bad.map((e) => e.event), ['failed']);
  } finally {
    await new Promise<void>((ok) => app.close(() => ok()));
    await f.close();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPage, resolve, runTool, RAW_LIMIT, ToolError, type ToolContext } from '../src/tools.ts';
import { builderBloat, startFixtures } from '../src/fixtures.ts';

const ctx = (base: string, mode: 'raw' | 'lean' = 'lean', maxPages = 8): ToolContext => ({ mode, fetched: [], maxPages, fetch, base });

test('readPage keeps what a customer sees and drops scripts, styles and comments', () => {
  const html = `<html><head><title>Shop &amp; Co</title><script>var x = "<a href='/hidden'>no</a>";</script></head>
  <body><!-- note --><style>.a{}</style><nav><a href="/menu">Menu</a> <a href="#top">Top</a> <a href="tel:+1360">Call</a></nav>
  <p>Open 7&nbsp;AM to 3 PM</p><table><tr><td>Mon</td><td>9 to 5</td></tr></table><img src="/a.png" alt=""><img src="/b.png" alt="Storefront"></body></html>`;
  const v = readPage(html, 'https://shop.example/about/');
  assert.equal(v.title, 'Shop & Co');
  assert.match(v.text, /Open 7 AM to 3 PM/);
  assert.match(v.text, /Mon \| 9 to 5/);
  assert.doesNotMatch(v.text, /hidden|note|\.a\{/);
  assert.deepEqual(v.links, [
    { text: 'Menu', href: 'https://shop.example/menu' },
    { text: 'Call', href: 'tel:+1360' },
  ]);
  assert.deepEqual(v.imagesWithoutAlt, ['https://shop.example/a.png']);
});

test('resolve follows links like a browser and skips ones a customer cannot follow', () => {
  assert.equal(resolve('/book', 'http://127.0.0.1:9/services'), 'http://127.0.0.1:9/book');
  assert.equal(resolve('menu.html', 'https://a.example/x/'), 'https://a.example/x/menu.html');
  assert.equal(resolve('#top', 'https://a.example/'), undefined);
  assert.equal(resolve('javascript:void(0)', 'https://a.example/'), undefined);
});

test('the page-builder bloat is large and invisible', () => {
  const bloat = builderBloat();
  assert.ok(bloat.length > RAW_LIMIT, `bloat ${bloat.length} should pass the raw limit`);
  assert.equal(readPage(`<html><head>${bloat}</head><body><p>Hi</p></body></html>`, 'http://x/').text, 'Hi');
});

test('lean fetch_page returns readable text; raw returns HTML that the builder blob cuts off', async () => {
  const f = await startFixtures();
  try {
    const lean = JSON.parse(await runTool('fetch_page', { url: f.urls.harbor }, ctx(f.urls.harbor)));
    assert.match(lean.text, /418 Harbor Street/);
    assert.ok(lean.links.some((l: { href: string }) => l.href === `${f.urls.harbor}book`));
    assert.equal(lean.imagesWithoutAlt.length, 2, 'logo alt "logo" and the hours image count');
    assert.ok(JSON.stringify(lean).length < 5_000);

    const raw = JSON.parse(await runTool('fetch_page', { url: f.urls.harbor }, ctx(f.urls.harbor, 'raw')));
    assert.equal(raw.html.length, RAW_LIMIT);
    assert.doesNotMatch(raw.html, /418 Harbor Street/, 'the cut lands inside the builder blob, before the body');

    // A relative address: lean resolves it, raw (the naive version) cannot open it.
    const services = JSON.parse(await runTool('fetch_page', { url: '/services' }, ctx(f.urls.harbor)));
    assert.match(services.text, /Prices vary/);
    await assert.rejects(runTool('fetch_page', { url: '/services' }, ctx(f.urls.harbor, 'raw')), ToolError);

    // A PDF is reported as a download, not read as a page.
    const pdf = JSON.parse(await runTool('fetch_page', { url: '/forms/new-patient-form.pdf' }, ctx(f.urls.juniper)));
    assert.equal(pdf.type, 'application/pdf');
    assert.match(pdf.note, /download/);
    const missing = JSON.parse(await runTool('fetch_page', { url: '/nope' }, ctx(f.urls.harbor)));
    assert.equal(missing.status, 404);
  } finally {
    await f.close();
  }
});

test('check_link reports dead links as findings, and the raw version mistook relative links for dead ones', async () => {
  const f = await startFixtures();
  try {
    const dead = JSON.parse(await runTool('check_link', { url: `${f.urls.harbor}book` }, ctx(f.urls.harbor)));
    assert.deepEqual([dead.status, dead.works], [404, false]);
    const form = JSON.parse(await runTool('check_link', { url: '/forms/new-patient-form.pdf' }, ctx(f.urls.juniper)));
    assert.deepEqual([form.works, form.type], [true, 'application/pdf']);
    const v1 = JSON.parse(await runTool('check_link', { url: '/forms/new-patient-form.pdf' }, ctx(f.urls.juniper, 'raw')));
    assert.equal(v1.works, false, 'the false alarm the trace exposed');
  } finally {
    await f.close();
  }
});

test('the page budget stops a wandering agent', async () => {
  const f = await startFixtures();
  try {
    const c = ctx(f.urls.kettle, 'lean', 1);
    await runTool('fetch_page', { url: f.urls.kettle }, c);
    await assert.rejects(runTool('fetch_page', { url: `${f.urls.kettle}menu.html` }, c), /Page budget used up/);
    await assert.rejects(runTool('nope', {}, c), /Unknown tool/);
  } finally {
    await f.close();
  }
});

test('fixtures do not serve files outside their folder', async () => {
  const f = await startFixtures();
  try {
    for (const p of ['../kettle/menu.html', '%2e%2e/kettle/menu.html', '../../package.json']) {
      const r = await fetch(`${f.urls.juniper}${p}`);
      assert.doesNotMatch(await r.text(), /Ham and gruyere|"name": "front-door"/);
    }
  } finally {
    await f.close();
  }
});

test('guards: where the agent may go, phone links, bad entities, long pages, big bodies, bad escapes', async () => {
  const { allowed, decode, readBody, TEXT_LIMIT } = await import('../src/tools.ts');
  const base = 'https://shop.example/';
  assert.equal(allowed('https://shop.example/menu', base, true), undefined);
  assert.match(allowed('https://other.example/', base, true)!, /another site/);
  assert.equal(allowed('https://other.example/', base, false), undefined);
  for (const bad of ['http://169.254.169.254/latest/meta-data', 'http://127.0.0.1:8080/', 'http://192.168.1.1/', 'http://[::1]/']) assert.match(allowed(bad, base, false)!, /private or local/, bad);
  assert.equal(allowed('http://127.0.0.1:9/x', 'http://127.0.0.1:9/', true), undefined, 'a local site may read itself');
  assert.match(allowed('file:///etc/passwd', base, false)!, /Only web pages/);

  const c = ctx(base);
  assert.equal(JSON.parse(await runTool('check_link', { url: 'tel:+13605550142' }, c)).works, true);
  assert.equal(JSON.parse(await runTool('check_link', { url: 'mailto:shop@example.com' }, c)).works, true);
  await assert.rejects(runTool('check_link', { url: 'http://169.254.169.254/' }, c), /private or local/);
  await assert.rejects(runTool('fetch_page', { url: 'https://other.example/' }, c), /another site/);

  assert.equal(decode('a&#99999999;b&#x41;'), 'a�bA');

  const long = `<p>${'word '.repeat(3000)}</p><footer>Open 9 to 5. Call 360 555 0101</footer>`;
  const v = readPage(long, base);
  assert.ok(v.text.length <= TEXT_LIMIT + 100);
  assert.match(v.text, /Call 360 555 0101$/, 'the footer survives');
  assert.match(v.trimmed!, /showing at most/);

  const big = new Response('x'.repeat(5000));
  const r = await readBody(big, 1000);
  assert.deepEqual([r.text.length, r.cut], [1000, true]);

  const f = await startFixtures();
  try {
    const res = await fetch(`${f.urls.kettle}100%`);
    assert.equal(res.status, 400);
    assert.equal((await fetch(f.urls.kettle)).status, 200, 'the server is still up');
  } finally {
    await f.close();
  }
});

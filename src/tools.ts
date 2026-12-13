// The agent's tools: read a page, check a link. Two versions of fetch_page live here on purpose.
//
// "raw" is the naive version: it hands the model the page's HTML as served. On a site built
// with a page builder that is mostly inline scripts and styles, so every page costs tens of
// thousands of input tokens. "lean" (the default) hands over what a customer sees: the title, the
// readable text, every link resolved to a full address, and images that have no alt text.
// "raw" stays so the before trace can be reproduced: FRONT_DOOR_TOOLS=raw.

export type ToolMode = 'raw' | 'lean';

export interface ToolContext {
  mode: ToolMode;
  /** Pages fetched so far this run (the agent gets a page budget, not an open web). */
  fetched: string[];
  /** Highest number of pages one run may fetch. */
  maxPages: number;
  fetch: typeof fetch;
  /** The site being checked; relative links resolve against this address. */
  base: string;
}

export const RAW_LIMIT = 120_000;
export const TEXT_LIMIT = 6_000;
export const MAX_LINKS = 40;
/** Most of a page body read (2 MB); the rest is never downloaded. */
export const BODY_LIMIT = 2_000_000;

/** Read a response body up to `limit` bytes, then stop downloading. */
export async function readBody(res: Response, limit = BODY_LIMIT): Promise<{ text: string; cut: boolean }> {
  if (!res.body) return { text: '', cut: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let cut = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    if (size >= limit) {
      cut = true;
      await reader.cancel();
      break;
    }
  }
  return { text: new TextDecoder().decode(Buffer.concat(chunks).subarray(0, limit)), cut };
}

// Also the unspecified IPv6 address, IPv4-mapped IPv6 ("[::ffff:7f00:1]" is 127.0.0.1) and *.localhost.
const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1\]?$|\[::\]$|\[::ffff:|\[?f[cd][0-9a-f]{2}:|\[?fe80:)|\.localhost\.?$/i;

/**
 * Where the agent may go. fetch_page stays on the site being checked (a customer reads that site;
 * other sites are only link-checked). Neither tool reaches a private or local address unless the
 * site itself is on one (the sample sites run on 127.0.0.1), so text on a page cannot steer the
 * agent into a private network.
 */
/**
 * Follow redirects one hop at a time, so every hop passes the same address rules as the first
 * (a public page must not redirect the agent to a private or metadata address).
 */
async function fetchChecked(ctx: { fetch: typeof fetch; base: string }, target: string, sameSiteOnly: boolean): Promise<Response> {
  let url = target;
  for (let hop = 0; hop <= 5; hop++) {
    const res = await ctx.fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!next) return res;
    await res.body?.cancel();
    url = new URL(next, url).href;
    const refused = allowed(url, ctx.base, sameSiteOnly);
    if (refused) throw new Error(`redirected to a refused address: ${refused}`);
  }
  throw new Error('too many redirects');
}

export function allowed(target: string, base: string, sameSiteOnly: boolean): string | undefined {
  let u: URL;
  let b: URL;
  try {
    u = new URL(target);
    b = new URL(base);
  } catch {
    return 'Not a full web address.';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return `Only web pages can be opened, not ${u.protocol} links.`;
  if (sameSiteOnly && u.host !== b.host) return `That page is on another site (${u.host}). Use check_link to test links that leave ${b.host}.`;
  if (PRIVATE_HOST.test(u.hostname) && u.hostname !== b.hostname) return 'That is a private or local address, not part of the business website.';
  return undefined;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', mdash: '-', ndash: '-' };
export const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '\uFFFD';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? decode(m[2] ?? m[3] ?? m[4] ?? '') : undefined;
};

/** Resolve a link the way a browser would; undefined for links a customer cannot follow. */
export function resolve(href: string, from: string): string | undefined {
  const h = href.trim();
  if (!h || h.startsWith('#') || /^javascript:/i.test(h)) return undefined;
  try {
    return new URL(h, from).toString();
  } catch {
    return undefined;
  }
}

export interface PageView {
  url: string;
  status: number;
  title: string;
  text: string;
  links: { text: string; href: string }[];
  imagesWithoutAlt: string[];
  htmlBytes: number;
  trimmed?: string;
}

/** What a customer sees on a page: title, readable text, links and images missing alt text. */
export function readPage(html: string, url: string, status = 200): PageView {
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? '');
  const body = html
    .slice(0, BODY_LIMIT)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1>/gi, ' ');
  const links: PageView['links'] = [];
  for (const m of body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attr(`<a ${m[1]}>`, 'href');
    const abs = href ? resolve(href, url) : undefined;
    if (!abs) continue;
    const text = decode(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!links.some((l) => l.href === abs && l.text === text)) links.push({ text, href: abs });
  }
  const imagesWithoutAlt: string[] = [];
  for (const m of body.matchAll(/<img\b[^>]*>/gi)) {
    const alt = attr(m[0], 'alt');
    if (!alt || !alt.trim() || /^(image|logo|photo|img)$/i.test(alt.trim())) imagesWithoutAlt.push(resolve(attr(m[0], 'src') ?? '', url) ?? '(no src)');
  }
  const text = decode(
    body
      .replace(/<(br|\/p|\/h\d|\/li|\/tr|\/div|\/section|\/header|\/footer|\/nav|\/main|\/table|\/ul|\/ol)\b[^>]*>/gi, '\n')
      .replace(/<\/t[dh]>/gi, ' | ')
      .replace(/<[^>]+>/g, ' '),
  )
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').replace(/(\s*\|\s*)+$/, '').replace(/ ([.,;:!?])(?=\s|$)/g, '$1').trim())
    .filter(Boolean)
    .join('\n');
  // Long pages keep their start and their end: hours, address and phone usually sit in the footer.
  const clipped = text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT - 2000)}\n[... ${text.length - TEXT_LIMIT} characters of the middle left out ...]\n${text.slice(-2000)}` : text;
  // Links a customer acts on come first, so they survive the cap.
  const act = (l: { text: string; href: string }) => /^(tel|mailto|sms):|book|order|appointment|reserve|schedule|contact|hours|menu|price/i.test(`${l.href} ${l.text}`);
  const ranked = [...links.filter(act), ...links.filter((l) => !act(l))];
  return {
    url, status, title, text: clipped, links: ranked.slice(0, MAX_LINKS), imagesWithoutAlt, htmlBytes: Buffer.byteLength(html),
    ...(text.length > TEXT_LIMIT || links.length > MAX_LINKS ? { trimmed: `Text ${text.length} characters, ${links.length} links; showing at most ${TEXT_LIMIT} characters and ${MAX_LINKS} links.` } : {}),
  };
}

export const TOOL_DEFINITIONS = [
  {
    name: 'fetch_page',
    description: 'Open one page of the business website, the way a customer would. Returns what is on the page. Fetch only pages a customer could reach by following links.',
    input_schema: { type: 'object' as const, properties: { url: { type: 'string', description: 'Full address of the page, starting with http:// or https://' } }, required: ['url'] },
  },
  {
    name: 'check_link',
    description: 'Check whether a link works (booking, ordering, forms, maps) without reading the page. Returns the HTTP status or the connection error.',
    input_schema: { type: 'object' as const, properties: { url: { type: 'string', description: 'The link to check' } }, required: ['url'] },
  },
  {
    name: 'report',
    description: 'Finish: report what a customer can and cannot find. Call this exactly once, at the end.',
    input_schema: {
      type: 'object' as const,
      properties: {
        business: { type: 'string' },
        score: { type: 'integer', description: '0 to 100: how easily a new customer gets what they came for' },
        questions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              question: { type: 'string', enum: ['hours', 'contact', 'location', 'prices', 'booking'] },
              found: { type: 'boolean' },
              answer: { type: 'string', description: 'The answer as a customer would read it, or empty' },
              page: { type: 'string', description: 'Where it was found' },
              problem: { type: 'string', description: 'What gets in the way, or empty' },
            },
            required: ['question', 'found', 'answer', 'problem'],
          },
        },
        fixes: {
          type: 'array',
          description: 'Most important first, at most five',
          items: { type: 'object', properties: { fix: { type: 'string' }, why: { type: 'string' } }, required: ['fix', 'why'] },
        },
      },
      required: ['business', 'score', 'questions', 'fixes'],
    },
  },
];

export class ToolError extends Error {}

/** Run one tool. Returns the text handed back to the model; throws ToolError for a failed call. */
export async function runTool(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const url = typeof input.url === 'string' ? input.url : '';
  if (name === 'fetch_page') {
    if (ctx.fetched.length >= ctx.maxPages) throw new ToolError(`Page budget used up (${ctx.maxPages} pages). Report what you found.`);
    // The raw version passes the model's address straight to fetch: a relative link ("/book") throws.
    const target = ctx.mode === 'raw' ? url : resolve(url, ctx.base);
    if (!target) throw new ToolError(`Not an address a customer can open: ${url}`);
    // A relative address (raw version) fails here exactly as fetch would fail on it.
    const refused = /^https?:/i.test(target) ? allowed(target, ctx.base, true) : undefined;
    if (refused) throw new ToolError(refused);
    ctx.fetched.push(target);
    let res: Response;
    let html: string;
    let cut = false;
    try {
      res = await fetchChecked(ctx, target, true);
      const type = res.headers.get('content-type') ?? '';
      if (ctx.mode === 'lean' && type && !/html|text\/plain|xml/i.test(type)) {
        // A PDF menu or form is a finding in itself: a customer has to download it to read it.
        await res.body?.cancel();
        return JSON.stringify({ url: res.url || target, status: res.status, type, note: 'Not a web page: a customer has to download this file to read it.' });
      }
      ({ text: html, cut } = await readBody(res));
    } catch (e) {
      throw new ToolError(`Could not open ${target}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (ctx.mode === 'raw') return JSON.stringify({ url: target, status: res.status, html: html.slice(0, RAW_LIMIT) });
    if (!res.ok) return JSON.stringify({ url: res.url || target, status: res.status, note: 'The page did not load for a customer.' });
    return JSON.stringify({ ...readPage(html, res.url || target, res.status), ...(cut ? { bodyCut: `Only the first ${BODY_LIMIT / 1e6} MB of this page was read.` } : {}) });
  }
  if (name === 'check_link') {
    const target = ctx.mode === 'raw' ? url : resolve(url, ctx.base);
    if (!target) throw new ToolError(`Not an address: ${url}`);
    // Phone, email and text links open an app on the customer's phone: nothing to fetch.
    if (/^(tel|mailto|sms):/i.test(target)) return JSON.stringify({ url: target, works: true, note: 'Opens the phone, email or messages app. Not checked further.' });
    const refused = /^https?:/i.test(target) ? allowed(target, ctx.base, false) : undefined;
    if (refused) throw new ToolError(refused);
    try {
      const res = await fetchChecked(ctx, target, false);
      await res.body?.cancel();
      return JSON.stringify({ url: target, status: res.status, works: res.ok, type: res.headers.get('content-type') ?? '' });
    } catch (e) {
      // A dead link is a finding, not a broken tool: tell the model so it can report it.
      return JSON.stringify({ url: target, works: false, error: e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : String(e) });
    }
  }
  throw new ToolError(`Unknown tool: ${name}`);
}

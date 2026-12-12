// Three imaginary Port Alder businesses served from fixtures/, so the agent can be run, traced and
// tested without touching anyone's real website. Each has the kind of problem real small business
// sites have:
//   harbor   a page-builder site: every page carries a large inline builder script (the token
//            trap), hours only inside an image, a dead "Book a repair" link
//   juniper  hours that disagree between two pages, booking by printed form and fax
//   kettle   mostly right, but the "Order ahead" link points at a site that does not answer
import { createServer, type Server } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, normalize } from 'node:path';

export const SITES = ['harbor', 'juniper', 'kettle'] as const;
export type SiteName = (typeof SITES)[number];
const ROOT = join(import.meta.dirname, '..', 'fixtures');

/**
 * What a page builder puts in every page: component tree, fonts, experiments and tracking config
 * as one inline JSON blob plus runtime. About 180 KB, the same on every page, none of it visible.
 */
export function builderBloat(): string {
  const blocks = Array.from({ length: 900 }, (_, i) => ({
    id: `comp-${(i * 7919).toString(36)}`,
    type: ['Section', 'Column', 'RichText', 'Image', 'Button', 'Spacer'][i % 6],
    layout: { x: (i * 37) % 1280, y: i * 18, w: 320 + (i % 5) * 40, h: 24 + (i % 7) * 8, z: i % 4, responsive: { tablet: { hidden: i % 9 === 0 }, mobile: { stack: true, padding: [8, 16, 8, 16] } } },
    style: { font: 'Archivo', weight: 400 + (i % 3) * 100, color: `#${((i * 2654435761) >>> 8).toString(16).padStart(6, '0').slice(0, 6)}`, motion: i % 11 === 0 ? 'fade-up' : 'none' },
    analytics: { track: i % 4 === 0, label: `block_${i}` },
  }));
  const state = { site: 'hsb-311', version: '4.18.2', pages: 4, blocks };
  return `<style>${'.c{margin:0;padding:0;box-sizing:border-box}'.repeat(120)}</style>\n<script>window.__BUILDER_STATE__=${JSON.stringify(state)};</script>\n<script>${'function r(e){return e&&e.__esModule?e:{default:e}}'.repeat(150)}</script>`;
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** Serve one fixture site. Paths without an extension try .html; /book on harbor is the dead link. */
export function serveSite(name: SiteName): Server {
  const dir = join(ROOT, name);
  const bloat = name === 'harbor' ? builderBloat() : '';
  return createServer((req, res) => {
    let path: string;
    try {
      path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain' }).end('Bad address');
      return;
    }
    if (path.startsWith('/img/')) {
      res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
      return;
    }
    if (path.endsWith('.pdf')) {
      res.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF-1.4\n% New patient form\n%%EOF\n');
      return;
    }
    const rel = normalize(path === '/' ? '/index.html' : path).replace(/^(\.\.[/\\])+/, '');
    const candidates = [join(dir, rel), join(dir, `${rel}.html`)];
    const file = candidates.find((f) => f.startsWith(dir) && existsSync(f) && f.endsWith('.html'));
    if (!file) {
      res.writeHead(404, { 'content-type': 'text/html' }).end(`<!doctype html><title>Page not found</title>${bloat}<h1>404</h1><p>This page does not exist.</p>`);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(readFileSync(file, 'utf8').replace('<!--BUILDER-->', bloat));
  });
}

/** Start all three fixture sites on free local ports. */
export async function startFixtures(): Promise<{ urls: Record<SiteName, string>; close(): Promise<void> }> {
  const servers: Server[] = [];
  const urls = {} as Record<SiteName, string>;
  for (const name of SITES) {
    const server = serveSite(name);
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const addr = server.address();
    urls[name] = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/`;
    servers.push(server);
  }
  return { urls, close: () => Promise.all(servers.map((s) => new Promise<void>((ok) => s.close(() => ok())))).then(() => undefined) };
}

// A stand-in model for runs without an Anthropic key: it reads the pages it is given and follows
// the same steps a real model tends to (open the home page, two more pages, check the booking link,
// report). Its token counts are estimates (characters / 4) and its model name is "scripted", so
// Sentry shows the traces but prices them at zero. Useful to see a trace arrive before spending.
import { readPage } from './tools.ts';
import type { Block, CreateParams, ModelClient, ModelReply } from './agent.ts';

const est = (s: string) => Math.ceil(s.length / 4);

export class ScriptedClient implements ModelClient {
  calls = 0;
  messages = {
    create: async (p: CreateParams): Promise<ModelReply> => {
      this.calls++;
      const firstMsg = p.messages[0].content;
      const site = /https?:\/\/\S+/.exec(typeof firstMsg === 'string' ? firstMsg : firstMsg.map((b) => (b.type === 'text' ? b.text : '')).join(' '))?.[0] ?? '';
      const used = new Set<string>();
      const pages: { url: string; title: string; text: string; links: { text: string; href: string }[] }[] = [];
      const checks: string[] = [];
      for (const m of p.messages) {
        if (typeof m.content === 'string') continue;
        for (const b of m.content) {
          if (b.type === 'tool_use') used.add(`${b.name} ${String(b.input.url)}`);
          if (b.type === 'tool_result' && !b.is_error) {
            const r = JSON.parse(b.content) as Record<string, unknown>;
            if (typeof r.html === 'string') {
              // The raw version's HTML: the scripted model reads links as written, relative ones included.
              const view = readPage(r.html, String(r.url));
              const rawLinks = [...r.html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].map((x) => ({ href: x[1], text: x[2].replace(/<[^>]+>/g, '').trim() }));
              pages.push({ url: String(r.url), title: view.title, text: view.text, links: rawLinks });
            } else if (typeof r.text === 'string') pages.push({ url: String(r.url), title: String(r.title ?? ''), text: r.text, links: (r.links as { text: string; href: string }[]) ?? [] });
            else if ('works' in r) checks.push(`${r.url}: ${r.works ? 'works' : `dead (${r.status ?? r.error})`}`);
          }
        }
      }
      const reply = (content: Block[]): ModelReply => {
        const input = est(p.system + JSON.stringify(p.messages) + JSON.stringify(p.tools));
        return { id: `scripted_${this.calls}`, model: 'scripted', stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', content, usage: { input_tokens: input, output_tokens: est(JSON.stringify(content)) } };
      };
      const call = (name: string, url: string): ModelReply => reply([{ type: 'tool_use', id: `toolu_s${this.calls}`, name, input: { url } }]);

      if (!pages.length && !used.has(`fetch_page ${site}`)) return call('fetch_page', site);
      const links = pages.flatMap((pg) => pg.links);
      const isPage = (h: string) => !/^(tel:|mailto:)/.test(h) && !/\.(pdf|png|jpg)$/i.test(h) && !/book|order/i.test(h);
      const sameSite = (h: string) => h.startsWith('/') || h.startsWith(site);
      const next = links.find((l) => sameSite(l.href) && isPage(l.href) && pages.length < 3 && !used.has(`fetch_page ${l.href}`) && !pages.some((pg) => pg.url === l.href || pg.url === new URL(l.href, site).toString()) && l.href !== '/');
      if (next) return call('fetch_page', next.href);
      const action = links.find((l) => /book|order|form/i.test(`${l.text} ${l.href}`) && !/^tel:/.test(l.href) && !used.has(`check_link ${l.href}`));
      if (action) return call('check_link', action.href);

      const all = pages.map((pg) => pg.text).join('\n');
      const line = (re: RegExp) => all.split('\n').find((l) => re.test(l)) ?? '';
      const hours = line(/\b(AM|PM)\b|open\b/i);
      const phone = line(/\d{3} \d{3} \d{4}/);
      const where = line(/street|avenue|corner/i);
      const price = line(/\$\d/);
      const dead = checks.filter((c) => c.includes('dead'));
      // Opening times on more than one page that do not match.
      const times = [...new Set(all.split('\n').filter((l) => /\d(:\d\d)? ?(AM|PM)/.test(l)).map((l) => l.replace(/\s+/g, ' ').trim()))];
      const clash = times.length > 1 ? `Pages disagree: "${times[0]}" and "${times[1]}".` : '';
      const fax = /\bfax\b/i.test(all);
      const report = {
        business: pages[0]?.title.split(/[|,]/)[0].trim() || site,
        score: 100 - 15 * [hours, phone, where, price].filter((x) => !x).length - 15 * dead.length - (clash ? 15 : 0) - (fax ? 10 : 0),
        questions: [
          { question: 'hours', found: Boolean(hours), answer: hours, problem: clash || (/\b(AM|PM)\b/.test(hours) ? '' : 'No opening times in text a customer can read.') },
          { question: 'contact', found: Boolean(phone), answer: phone, problem: '' },
          { question: 'location', found: Boolean(where), answer: where, problem: '' },
          { question: 'prices', found: Boolean(price), answer: price, problem: price ? '' : 'No prices anywhere.' },
          { question: 'booking', found: checks.length > dead.length, answer: checks.join('; '), problem: dead.length ? `Dead link: ${dead.join('; ')}` : fax ? 'Booking means printing a form and faxing it.' : '' },
        ],
        fixes: [
          ...(clash ? [{ fix: 'Make the opening hours match on every page.', why: 'A customer who trusts the wrong page finds the door locked.' }] : []),
          ...(fax ? [{ fix: 'Let people book online or by phone instead of by fax.', why: 'Almost nobody has a fax machine.' }] : []),
          ...(dead.length ? [{ fix: 'Fix or remove the dead booking or ordering link.', why: 'A customer who clicks it gives up.' }] : []),
          ...(price ? [] : [{ fix: 'Put a few starting prices on the site.', why: 'People skip shops that make them ask.' }]),
        ],
      };
      return reply([{ type: 'text', text: 'Done.' }, { type: 'tool_use', id: `toolu_s${this.calls}`, name: 'report', input: report }]);
    },
  };
}

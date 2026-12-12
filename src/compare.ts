// The before and after table: for each site, the latest run in each tool mode.

export interface RunRow {
  site: string;
  mode: string;
  model: string;
  at: string;
  turns: number;
  tokens: { input: number; output: number; cacheRead?: number };
  ms: number;
  pages: number;
  toolCalls: number;
  toolErrors: number;
  score?: number;
  error?: string;
}

const n = (v: number) => v.toLocaleString('en-US');

export function compare(rows: RunRow[]): string {
  const latest = new Map<string, RunRow>();
  for (const r of rows) {
    const key = `${r.site}\u0000${r.mode}`;
    const prev = latest.get(key);
    if (!prev || prev.at <= r.at) latest.set(key, r);
  }
  const sites = [...new Set(rows.map((r) => r.site))];
  const cell = (r: RunRow | undefined, f: (r: RunRow) => string) => (r ? f(r) : '-');
  const lines = ['| Site | Tools | Model | Input tokens | Output tokens | Model calls | Tool calls (failed) | Pages | Seconds | Score |', '|---|---|---|---|---|---|---|---|---|---|'];
  const totals: Record<string, { input: number; output: number; calls: number; errors: number; ms: number; runs: number }> = {};
  for (const site of sites) {
    for (const mode of ['raw', 'lean']) {
      const r = latest.get(`${site}\u0000${mode}`);
      if (!r) continue;
      const t = (totals[mode] ??= { input: 0, output: 0, calls: 0, errors: 0, ms: 0, runs: 0 });
      t.input += r.tokens.input;
      t.output += r.tokens.output;
      t.calls += r.turns;
      t.errors += r.toolErrors;
      t.ms += r.ms;
      t.runs++;
      lines.push(`| ${site} | ${mode} | ${r.model} | ${n(r.tokens.input)} | ${n(r.tokens.output)} | ${r.turns} | ${r.toolCalls} (${r.toolErrors}) | ${r.pages} | ${(r.ms / 1000).toFixed(1)} | ${cell(r, (x) => (x.error ? `failed: ${x.error}` : String(x.score ?? '-')))} |`);
    }
  }
  const out = [lines.join('\n')];
  const raw = totals.raw;
  const lean = totals.lean;
  for (const [mode, t] of Object.entries(totals)) out.push(`${mode}: ${n(t.input)} input tokens, ${n(t.output)} output, ${t.calls} model calls, ${t.errors} failed tool calls, ${(t.ms / 1000).toFixed(1)} s over ${t.runs} site${t.runs === 1 ? '' : 's'}.`);
  if (raw && lean && lean.input > 0) out.push(`Lean used ${(raw.input / lean.input).toFixed(1)}x fewer input tokens than raw.`);
  return out.join('\n\n');
}

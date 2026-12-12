import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, type RunRow } from '../src/compare.ts';

const row = (site: string, mode: string, at: string, input: number, extra: Partial<RunRow> = {}): RunRow => ({ site, mode, model: 'm', at, turns: 3, tokens: { input, output: 10 }, ms: 1500, pages: 2, toolCalls: 3, toolErrors: 0, score: 70, ...extra });

test('compare keeps the latest run per site and mode and totals each mode', () => {
  const out = compare([
    row('harbor', 'raw', '2026-12-12T10:00:00Z', 1_000_000),
    row('harbor', 'raw', '2026-12-12T11:00:00Z', 48_000, { toolErrors: 1 }),
    row('harbor', 'lean', '2026-12-12T11:05:00Z', 6_000),
    row('kettle', 'lean', '2026-12-12T11:06:00Z', 4_000, { error: 'overloaded', score: undefined }),
  ]);
  assert.match(out, /\| harbor \| raw \| m \| 48,000 \| 10 \| 3 \| 3 \(1\) \| 2 \| 1\.5 \| 70 \|/);
  assert.doesNotMatch(out, /1,000,000/);
  assert.match(out, /kettle \| lean .* failed: overloaded/);
  assert.match(out, /raw: 48,000 input tokens/);
  assert.match(out, /lean: 10,000 input tokens/);
  assert.match(out, /Lean used 4\.8x fewer input tokens than raw\./);
});

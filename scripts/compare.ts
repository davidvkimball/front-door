// Before and after, from reports/runs.json: the latest raw and lean run of each site, side by side,
// as a Markdown table ready to paste into a write-up.
//
//   FRONT_DOOR_TOOLS=raw pnpm check && pnpm check && pnpm compare
import { existsSync, readFileSync } from 'node:fs';
import { compare, type RunRow } from '../src/compare.ts';

const log = 'reports/runs.json';
if (!existsSync(log)) {
  console.log('No runs yet. Run `FRONT_DOOR_TOOLS=raw pnpm check` and then `pnpm check` first.');
  process.exit(1);
}
console.log(compare(JSON.parse(readFileSync(log, 'utf8')) as RunRow[]));

// The web page: http://127.0.0.1:4321 (PORT to change). Sample sites are served locally.
//
//   pnpm start
//
// Same environment as `pnpm check`: ANTHROPIC_API_KEY (else the scripted model), SENTRY_DSN,
// CLAUDE_MODEL, FRONT_DOOR_TOOLS (the default tool mode; the page can switch per check).
import Anthropic from '@anthropic-ai/sdk';
import { DEFAULT_MODEL, type ModelClient } from '../src/agent.ts';
import { startFixtures } from '../src/fixtures.ts';
import { ScriptedClient } from '../src/scripted.ts';
import { createApp } from '../src/server.ts';

const key = process.env.ANTHROPIC_API_KEY;
const client: ModelClient = key ? (new Anthropic({ apiKey: key }) as unknown as ModelClient) : new ScriptedClient();
const model = key ? (process.env.CLAUDE_MODEL ?? DEFAULT_MODEL) : 'scripted';
const fixtures = await startFixtures();
const port = Number(process.env.PORT) || 4321;
createApp({ client, model, samples: fixtures.urls, defaultMode: process.env.FRONT_DOOR_TOOLS === 'raw' ? 'raw' : 'lean' }).listen(port, '127.0.0.1', () => {
  if (!key) console.log('No ANTHROPIC_API_KEY: a scripted model stands in.');
  if (!process.env.SENTRY_DSN) console.log('No SENTRY_DSN: traces are not sent anywhere.');
  console.log(`Front Door: http://127.0.0.1:${port}/`);
});

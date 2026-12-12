// Sentry options shared by the app (src/instrument.ts) and the tests, so the tests check the
// same setup that real runs use.
import type { NodeOptions } from '@sentry/node';

export function sentryOptions(): NodeOptions {
  return {
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT ?? 'development',
    release: process.env.SENTRY_RELEASE ?? `front-door@${process.env.FRONT_DOOR_TOOLS === 'raw' ? 'v1-raw' : 'v2-lean'}`,
    // Every run is traced: a site check is a handful of spans, and the point is to see all of them.
    tracesSampleRate: 1.0,
    // Prompts, page text and tool results are recorded on the spans (the default for gen_ai data).
    // The pages are public websites; nothing private goes in.
    dataCollection: { genAI: { inputs: true, outputs: true } },
    // The SDK instruments the Anthropic client on its own. Front Door makes its own chat spans (so
    // they carry the agent's attributes), and with both on every model call was counted twice.
    integrations: (defaults) => defaults.filter((i) => i.name !== 'Anthropic_AI'),
  };
}

// Sentry setup, loaded before anything else (node --import ./src/instrument.ts). With no
// SENTRY_DSN the SDK stays off and the agent's spans cost nothing.
import * as Sentry from '@sentry/node';

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  environment: process.env.SENTRY_ENVIRONMENT ?? 'development',
  release: process.env.SENTRY_RELEASE ?? `front-door@${process.env.FRONT_DOOR_TOOLS === 'raw' ? 'v1-raw' : 'v2-lean'}`,
  // Every run is traced: a site check is a handful of spans, and the point is to see all of them.
  tracesSampleRate: 1.0,
  // Prompts, page text and tool results are recorded on the spans (the default for gen_ai data).
  // The pages are public websites; nothing private goes in.
  dataCollection: { genAI: { inputs: true, outputs: true } },
});

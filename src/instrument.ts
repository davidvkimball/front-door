// Sentry setup, loaded before anything else (node --import ./src/instrument.ts). With no
// SENTRY_DSN the SDK stays off and the agent's spans cost nothing.
import * as Sentry from '@sentry/node';
import { sentryOptions } from './sentry-options.ts';

Sentry.init(sentryOptions());

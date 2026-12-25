import { TypeSafeClient } from '@typesafe-ai/sdk';

// Pinned because confidence thresholds are tuned per version and aliases can move.
const JEV_MODEL = 'jev-1.16.0';

let client: TypeSafeClient | undefined;

export function getJevClient(): TypeSafeClient {
  client ??= new TypeSafeClient({
    apiKey: process.env.JEV_API_KEY,
    baseURL: process.env.JEV_API_URL || 'https://api.typesafe.ai',
    defaultModel: JEV_MODEL,
    // Fail fast: the LLM can always take over.
    timeout: 5_000,
    retry: { maxRetries: 1 },
  });
  return client;
}

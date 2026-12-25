const CHARS_PER_TOKEN = 4;

/** Rough size estimate used for routing only. Billing figures come from the APIs. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

import type { RequestTelemetry, SessionTotals } from '@/types';

// USD per million tokens, checked December 2026. Update these whenever LLM_MODEL or the Jev model changes.
const PRICE = {
  jevInput: 0.042,
  llmInput: 4,
  llmOutput: 20,
};

const MAX_SESSIONS = 1_000;
const BASE_THRESHOLD = 0.9;
const RAISED_THRESHOLD = 0.94;
const MAX_EXPLAIN_RATE = 0.25;
const MIN_CARDS_FOR_RATE = 20;

/** Money saved by avoiding LLM tokens, less what Jev cost to do it. */
export function netSavingsUsd(saved: { input: number; output: number }, jevTokens: number): number {
  return (
    (saved.input * PRICE.llmInput + saved.output * PRICE.llmOutput - jevTokens * PRICE.jevInput) /
    1e6
  );
}

/** In-memory totals. They reset when the server restarts. */
export class TokenTracker {
  private sessions = new Map<string, SessionTotals>();
  private jevCards = 0;
  private explainClicks = 0;

  recordExplainClick(): void {
    this.explainClicks++;
  }

  explainRate(): number {
    return this.jevCards === 0 ? 0 : this.explainClicks / this.jevCards;
  }

  /** Raises the bar for quick answers when users keep asking for explanations. */
  currentThreshold(): number {
    const enoughData = this.jevCards >= MIN_CARDS_FOR_RATE;
    return enoughData && this.explainRate() > MAX_EXPLAIN_RATE ? RAISED_THRESHOLD : BASE_THRESHOLD;
  }

  record(sessionId: string, request: RequestTelemetry): SessionTotals {
    if (request.route === 'jev') this.jevCards++;

    const previous = this.sessions.get(sessionId);
    const totals: SessionTotals = {
      requests: (previous?.requests ?? 0) + 1,
      jevInputTokens: (previous?.jevInputTokens ?? 0) + request.jevInputTokens,
      llmInputTokens: (previous?.llmInputTokens ?? 0) + request.llmInputTokens,
      llmOutputTokens: (previous?.llmOutputTokens ?? 0) + request.llmOutputTokens,
      estimatedTokensSaved: (previous?.estimatedTokensSaved ?? 0) + request.estimatedTokensSaved,
      estimatedNetSavingsUsd:
        (previous?.estimatedNetSavingsUsd ?? 0) + request.estimatedNetSavingsUsd,
    };

    // Re-insert so the map stays ordered by last use, then evict the oldest.
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, totals);
    if (this.sessions.size > MAX_SESSIONS) {
      this.sessions.delete(this.sessions.keys().next().value!);
    }
    return totals;
  }
}

export const tokenTracker = new TokenTracker();

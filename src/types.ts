export type AnswerType = 'boolean' | 'score';

export interface ChatRequest {
  prompt: string;
  contextText?: string;
  /** Set when the user clicks "Explain why" on a decision card. */
  forceLlm?: boolean;
  confidenceThreshold?: number;
  sessionId?: string;
}

export interface JevCard {
  answerType: AnswerType;
  value: boolean | number;
  confidence: number;
  /** Estimated generative tokens avoided. */
  tokensSaved: number;
}

export type Route = 'jev' | 'llm' | 'filtered_llm';

export interface RequestTelemetry {
  route: Route;
  jevInputTokens: number;
  llmInputTokens: number;
  llmOutputTokens: number;
  /** Estimated generative tokens avoided by a Jev answer or by pruning. */
  estimatedTokensSaved: number;
  /** Estimated money saved after paying for Jev. Negative when Jev was pure overhead. */
  estimatedNetSavingsUsd: number;
  chunksKept?: number;
  chunksTotal?: number;
  /** Set when Jev failed and the request went to the LLM instead. */
  jevUnavailable?: boolean;
}

export interface SessionTotals {
  requests: number;
  jevInputTokens: number;
  llmInputTokens: number;
  llmOutputTokens: number;
  estimatedTokensSaved: number;
  estimatedNetSavingsUsd: number;
}

export type ServerEvent =
  | { event: 'jev_card'; data: JevCard }
  | { event: 'llm_chunk'; data: { text: string } }
  | { event: 'telemetry'; data: { request: RequestTelemetry; session: SessionTotals } }
  | { event: 'error'; data: { message: string } };

export const MAX_PROMPT_CHARS = 100_000;
export const MAX_CONTEXT_CHARS = 400_000;

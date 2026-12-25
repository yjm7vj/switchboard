import { filterChunks, type ChunkFilterResult } from './chunkFilter';
import { runHeuristicGate } from './heuristicGate';
import { evaluateWithJev } from './jevMetaRouter';
import { streamLlm, type LlmRequest } from './llmEscalator';
import { estimateTokens } from './tokens';
import { netSavingsUsd, tokenTracker, type TokenTracker } from '@/telemetry/tokenTracker';
import type { ChatRequest, RequestTelemetry, ServerEvent } from '@/types';

// Assumed size of the written answer a decision card replaces.
const TYPICAL_ANSWER_TOKENS = 150;

export interface PipelineDeps {
  evaluateWithJev: typeof evaluateWithJev;
  filterChunks: typeof filterChunks;
  streamLlm: typeof streamLlm;
  tracker: TokenTracker;
}

const defaultDeps: PipelineDeps = {
  evaluateWithJev,
  filterChunks,
  streamLlm,
  tracker: tokenTracker,
};

/** Runs one chat request through the tiers, emitting events as results arrive. */
export async function handleChat(
  request: ChatRequest,
  emit: (event: ServerEvent) => void,
  signal?: AbortSignal,
  deps: PipelineDeps = defaultDeps,
): Promise<void> {
  const { prompt, contextText = '', forceLlm = false, sessionId = 'anonymous' } = request;
  const { tracker } = deps;

  let jevInputTokens = 0;
  let jevUnavailable = false;
  let filtered: ChunkFilterResult | undefined;

  const finish = (telemetry: RequestTelemetry) => {
    const session = tracker.record(sessionId, telemetry);
    // Counts only. Prompts and documents are never logged.
    console.info(JSON.stringify({ type: 'request', ...telemetry, explainRate: tracker.explainRate() }));
    emit({ event: 'telemetry', data: { request: telemetry, session } });
  };

  // Jev is an optimization, so a Jev failure falls through to the LLM.
  const onJevFailure = (error: unknown) => {
    if (signal?.aborted) throw error;
    jevUnavailable = true;
    console.warn('Jev call failed; using the LLM.', error instanceof Error ? error.message : error);
  };

  // What the LLM would have used to answer this directly.
  const directInput = estimateTokens(prompt) + estimateTokens(contextText);

  if (forceLlm) tracker.recordExplainClick();
  const decision = forceLlm ? 'DIRECT_LLM' : runHeuristicGate(prompt, contextText);

  if (decision === 'JEV_META_ROUTE') {
    try {
      const threshold = request.confidenceThreshold ?? tracker.currentThreshold();
      const result = await deps.evaluateWithJev(prompt, contextText, threshold, signal);
      jevInputTokens = result.jevInputTokens;

      if (result.action === 'DIRECT_ANSWER') {
        const tokensSaved = directInput + TYPICAL_ANSWER_TOKENS;
        emit({
          event: 'jev_card',
          data: {
            answerType: result.answerType,
            value: result.value,
            confidence: result.confidence,
            tokensSaved,
          },
        });
        finish({
          route: 'jev',
          jevInputTokens,
          llmInputTokens: 0,
          llmOutputTokens: 0,
          estimatedTokensSaved: tokensSaved,
          estimatedNetSavingsUsd: netSavingsUsd(
            { input: directInput, output: TYPICAL_ANSWER_TOKENS },
            jevInputTokens,
          ),
        });
        return;
      }
    } catch (error) {
      onJevFailure(error);
    }
  } else if (decision === 'JEV_BULK_FILTER') {
    try {
      const addTokens = (tokens: number) => {
        jevInputTokens += tokens;
      };
      filtered = await deps.filterChunks(prompt, contextText, addTokens, signal);
    } catch (error) {
      onJevFailure(error);
    }
  }

  const llmRequest: LlmRequest = {
    prompt,
    contextText: filtered?.text ?? contextText,
    excerpts: filtered !== undefined && filtered.chunksKept < filtered.chunksTotal,
    explain: forceLlm,
  };
  const usage = await deps.streamLlm(
    llmRequest,
    (text) => emit({ event: 'llm_chunk', data: { text } }),
    signal,
  );

  // An explanation cancels the saving its decision card claimed.
  const saved = forceLlm
    ? { input: -directInput, output: -TYPICAL_ANSWER_TOKENS }
    : { input: filtered?.generativeTokensSaved ?? 0, output: 0 };
  finish({
    route: llmRequest.excerpts ? 'filtered_llm' : 'llm',
    jevInputTokens,
    llmInputTokens: usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
    llmOutputTokens: usage.outputTokens,
    estimatedTokensSaved: saved.input + saved.output,
    estimatedNetSavingsUsd: netSavingsUsd(saved, jevInputTokens),
    ...(filtered && { chunksKept: filtered.chunksKept, chunksTotal: filtered.chunksTotal }),
    jevUnavailable: jevUnavailable || undefined,
  });

  if (usage.stopReason === 'refusal') {
    emit({ event: 'error', data: { message: 'The model declined to answer this request.' } });
  } else if (usage.stopReason === 'max_tokens') {
    emit({ event: 'error', data: { message: 'The answer hit its length limit and was cut off.' } });
  }
}

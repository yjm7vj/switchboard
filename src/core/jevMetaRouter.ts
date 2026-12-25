import { choice, noul, score } from '@typesafe-ai/sdk';
import { getJevClient } from './jevClient';
import { estimateTokens } from './tokens';
import type { AnswerType } from '@/types';

export const DEFAULT_CONFIDENCE_THRESHOLD = 0.9;

// Jev allows 32k tokens for state plus one question. Leave room for estimate error.
const MAX_STATE_TOKENS = 20_000;

export type JevRoutingResult =
  | {
      action: 'DIRECT_ANSWER';
      answerType: AnswerType;
      value: boolean | number;
      confidence: number;
      jevInputTokens: number;
    }
  | { action: 'ESCALATE_TO_LLM'; confidence: number; jevInputTokens: number };

// Questions refer to state fields by name. The user's text is never spliced into them.
const QUESTIONS = {
  intent: choice('What kind of answer does `user_prompt` ask for?', {
    needs_prose_generation:
      'Anything that needs written text, an explanation, code, a list, a specific fact or name, a calculation, counting, date arithmetic, or several reasoning steps',
    yes_no_question:
      'A single question fully answered by the word yes or no, with no calculation, counting or date comparison',
    rating_question:
      'A request to rate, score or grade one thing, fully answered by a number from 1 to 5',
  }),
  yes: noul('Is yes the correct answer to the question in `user_prompt`, given `context`?'),
  rating: score('Rate the subject of `user_prompt` on the quality it asks about, given `context`.', [
    'Very low or very poor',
    'Low or poor',
    'Middling or average',
    'High or good',
    'Very high or excellent',
  ]),
};

export interface JevAnswers {
  intent: { choice: string; probabilities: Readonly<Record<string, number>> };
  yes: { noul: number };
  rating: { score: number; confidence: number };
}

/** Turns raw Jev answers into a routing decision. Pure, so thresholds can be tested. */
export function decideRoute(
  answers: JevAnswers,
  jevInputTokens: number,
  threshold: number,
): JevRoutingResult {
  const intentConfidence = answers.intent.probabilities[answers.intent.choice] ?? 0;
  const escalate = (confidence: number): JevRoutingResult => ({
    action: 'ESCALATE_TO_LLM',
    confidence,
    jevInputTokens,
  });

  if (intentConfidence < threshold) return escalate(intentConfidence);

  if (answers.intent.choice === 'yes_no_question') {
    // A noul is P(yes) and has no confidence field, so use P(the answer we would show).
    const pYes = answers.yes.noul;
    const confidence = Math.max(pYes, 1 - pYes);
    if (confidence < threshold) return escalate(confidence);
    return {
      action: 'DIRECT_ANSWER',
      answerType: 'boolean',
      value: pYes >= 0.5,
      confidence,
      jevInputTokens,
    };
  }

  if (answers.intent.choice === 'rating_question') {
    const { score: level, confidence } = answers.rating;
    if (confidence < threshold) return escalate(confidence);
    return {
      action: 'DIRECT_ANSWER',
      answerType: 'score',
      value: level + 1, // Jev levels start at 0; the card shows 1 to 5.
      confidence,
      jevInputTokens,
    };
  }

  return escalate(intentConfidence);
}

export async function evaluateWithJev(
  prompt: string,
  contextText = '',
  confidenceThreshold = DEFAULT_CONFIDENCE_THRESHOLD,
  signal?: AbortSignal,
): Promise<JevRoutingResult> {
  if (estimateTokens(prompt) + estimateTokens(contextText) > MAX_STATE_TOKENS) {
    return { action: 'ESCALATE_TO_LLM', confidence: 0, jevInputTokens: 0 };
  }

  const { answers, usage } = await getJevClient().systemOne(
    {
      state: { user_prompt: prompt, context: contextText || '(none provided)' },
      questions: QUESTIONS,
    },
    { signal },
  );
  return decideRoute(answers, usage.input_tokens ?? 0, confidenceThreshold);
}

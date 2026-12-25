import { describe, expect, it } from 'vitest';
import { decideRoute, type JevAnswers } from '@/core/jevMetaRouter';

function answers(intent: string, p: number, yes = 0.5, rating = { score: 2, confidence: 0 }): JevAnswers {
  return { intent: { choice: intent, probabilities: { [intent]: p } }, yes: { noul: yes }, rating };
}

describe('decideRoute', () => {
  it('answers confident yes and confident no', () => {
    expect(decideRoute(answers('yes_no_question', 0.95, 0.97), 5, 0.9)).toMatchObject({
      action: 'DIRECT_ANSWER', value: true, confidence: 0.97,
    });
    const no = decideRoute(answers('yes_no_question', 0.95, 0.02), 5, 0.9);
    expect(no).toMatchObject({ action: 'DIRECT_ANSWER', value: false });
    expect(no.confidence).toBeCloseTo(0.98);
  });

  it('converts Jev levels 0-4 to a 1-5 rating', () => {
    const a = answers('rating_question', 0.95, 0.5, { score: 3.4, confidence: 0.92 });
    const result = decideRoute(a, 5, 0.9);
    expect(result).toMatchObject({ action: 'DIRECT_ANSWER', answerType: 'score' });
    expect('value' in result && result.value).toBeCloseTo(4.4);
  });

  it.each([
    ['prose', answers('needs_prose_generation', 0.99, 0.99)],
    ['unsure intent', answers('yes_no_question', 0.8, 0.99)],
    ['unsure answer', answers('yes_no_question', 0.99, 0.6)],
    ['unsure rating', answers('rating_question', 0.99, 0.99, { score: 4, confidence: 0.5 })],
  ])('escalates on %s', (_name, a) => {
    expect(decideRoute(a, 5, 0.9)).toMatchObject({ action: 'ESCALATE_TO_LLM', jevInputTokens: 5 });
  });
});

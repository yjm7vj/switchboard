import { estimateTokens } from './tokens';

export type RouteDecision = 'DIRECT_LLM' | 'JEV_META_ROUTE' | 'JEV_BULK_FILTER';

// A needless Jev check costs roughly 1/300 of a needless LLM answer, so every rule here
// leans towards Jev. Only skip it when the prompt clearly asks for generated text.

/** Polite lead-ins that hide the real verb, such as "Hi, could you please". */
const OPENERS =
  /^(?:(?:hey|hi|hello|ok|okay|please|kindly|(?:can|could|would|will) you|i (?:need|want) you to|i(?:'|\u2019)?d like you to|i would like you to|help me(?: to)?)\b[\s,!.]*)+/i;

/** Requires a space after the verb, which rules out "write-offs" and "Build: passed". */
const GENERATIVE_REQUEST =
  /^(?:(?:write|draft|create|generate|debug|explain|brainstorm|rewrite|translate|summari[sz]e|fix|build|refactor|implement)\s|code\s+(?:a|an|the|me|up|this|some)\s)/i;

/** Signs that a yes/no or a rating might be all the user wants. */
const QUICK_ANSWER_CUES =
  /\b(?:yes or no|yes\/no|y\/n|true or false|true\/false|rate|rating|score|grade|out of (?:5|five|10|ten)|scale of|(?:1|one) ?(?:-|\u2013|to) ?(?:5|five|10|ten)|one[- ]word|whether|(?:is|are|was|were|does|do|did|has|have|should|can|will) (?:this|that|it|these|those|they|he|she|i|we|there|the))\b/i;

function isClearlyGenerative(prompt: string): boolean {
  const trimmed = prompt.trim();
  const request = trimmed.replace(OPENERS, '');
  // "Can you write a poem?" is a request. "Write access enabled?" is a question.
  const isBareQuestion = request === trimmed && trimmed.includes('?');
  return GENERATIVE_REQUEST.test(request) && !isBareQuestion && !QUICK_ANSWER_CUES.test(request);
}

export function runHeuristicGate(prompt: string, contextText = ''): RouteDecision {
  const contextTokens = estimateTokens(contextText);

  // 1. Large context benefits from Jev pruning before the LLM reads it.
  if (contextTokens > 1500) return 'JEV_BULK_FILTER';

  // 2. Unmistakable writing or coding requests skip Jev entirely.
  if (contextTokens < 200 && isClearlyGenerative(prompt)) return 'DIRECT_LLM';

  // 3. Everything else, including anything doubtful, goes to the meta-router.
  return 'JEV_META_ROUTE';
}

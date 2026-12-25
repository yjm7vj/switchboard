import { describe, expect, it } from 'vitest';
import { runHeuristicGate } from '@/core/heuristicGate';

const tokens = (n: number) => 'x'.repeat(n * 4);

describe('runHeuristicGate', () => {
  it.each([
    'Write a poem about rain',
    '  debug this function',
    'TRANSLATE hello to French',
    'Please write a poem',
    'Can you write a poem?',
    'Hi, could you please fix my login function?',
    'I need you to refactor the parser',
    'I\u2019d like you to summarize the French Revolution',
    'Help me draft an email to my landlord',
    'Code a snake game in Python',
  ])('skips Jev for "%s"', (prompt) => expect(runHeuristicGate(prompt)).toBe('DIRECT_LLM'));

  it.each([
    // Starts with a listed verb, but may only need a quick answer
    'Code check: is this safe, yes or no?',
    'Explain in one word: spam or not',
    'Explain whether this is legal',
    'Create a rating from 1 to 5 for this pitch',
    'Generate a score for this essay',
    'Can you write yes or no: is it raining in this photo',
    'Write access enabled for guests?',
    // The verb is really a noun or part of another word
    'Write-offs are allowed here, right?',
    'Build: passed or failed',
    'Code quality is good here, agree',
    'Story points look too high, agree?',
    'Codename Falcon: is it approved?',
    'Created items are billable, right?',
    // No generative verb
    'Is this spam?',
    'Can you code?',
    'Please rate this pitch',
    'Please',
  ])('asks Jev about "%s"', (prompt) =>
    expect(runHeuristicGate(prompt)).toBe('JEV_META_ROUTE'),
  );

  it('applies the context limits exactly', () => {
    expect(runHeuristicGate('Write a reply', tokens(199))).toBe('DIRECT_LLM');
    expect(runHeuristicGate('Write a reply', tokens(200))).toBe('JEV_META_ROUTE');
    expect(runHeuristicGate('Write a reply', tokens(1500))).toBe('JEV_META_ROUTE');
    expect(runHeuristicGate('Write a reply', tokens(1501))).toBe('JEV_BULK_FILTER');
  });
});

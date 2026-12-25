import { describe, expect, it, vi } from 'vitest';
import { filterChunks, splitIntoChunks, type ChunkScorer } from '@/core/chunkFilter';

const paragraph = (label: string) => `${label} ${'word '.repeat(350)}`.trim();
const doc = (count: number) =>
  Array.from({ length: count }, (_, i) => paragraph(`S${i}.`)).join('\n\n');

function scorer(relevance: (chunk: string) => number, whole = 0): ChunkScorer {
  return {
    needsWholeDocument: vi.fn(async () => ({ probability: whole, inputTokens: 10 })),
    relevance: vi.fn(async (_prompt: string, chunk: string) => ({
      probability: relevance(chunk),
      inputTokens: 100,
    })),
  };
}

describe('splitIntoChunks', () => {
  it('keeps every chunk within about 500 tokens and loses no words', () => {
    const text = `${doc(6)}\n\n${'long '.repeat(3000)}`;
    const { chunks } = splitIntoChunks(text);
    expect(Math.max(...chunks.map((c) => c.length))).toBeLessThanOrEqual(2000);
    expect(chunks.join(' ').split(/\s+/).filter(Boolean)).toEqual(text.split(/\s+/).filter(Boolean));
  });

  it('splits text that has no boundaries at all', () => {
    const { chunks } = splitIntoChunks('x'.repeat(5000));
    expect(chunks.join('')).toBe('x'.repeat(5000));
  });

  it('splits CSV on records, keeping quoted newlines together', () => {
    const rows = Array.from({ length: 200 }, (_, i) => `${i},"line one\nline two, more"`);
    const { header, chunks } = splitIntoChunks(['id,note', ...rows].join('\n'));
    expect(header).toBe('id,note');
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('\n')).toBe(rows.join('\n'));
    for (const chunk of chunks) expect(chunk).toMatch(/^\d+,"/);
  });

  it('splits JSON arrays on items', () => {
    const items = Array.from({ length: 200 }, (_, id) => ({ id, name: `Item ${id}` }));
    const { chunks } = splitIntoChunks(JSON.stringify(items, null, 2));
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.flatMap((c) => c.split('\n').map((l) => JSON.parse(l)))).toEqual(items);
  });
});

describe('filterChunks', () => {
  it('keeps only relevant chunks and reports the saving', async () => {
    let jevTokens = 0;
    const result = await filterChunks('q', doc(8), (n) => (jevTokens += n), undefined,
      scorer((c) => (c.startsWith('S2.') || c.startsWith('S5.') ? 0.75 : 0.74)));
    expect(result.chunksKept).toBe(2);
    expect(result.chunksTotal).toBe(8);
    expect(result.text.match(/S\d\./g)).toEqual(['S2.', 'S5.']);
    expect(result.text.match(/\[\.\.\.\]/g)).toHaveLength(3);
    expect(result.generativeTokensSaved).toBeGreaterThan(2000);
    expect(jevTokens).toBe(10 + 8 * 100);
  });

  it('keeps the top three, in document order, when nothing passes', async () => {
    const scores: Record<string, number> = { S1: 0.3, S4: 0.5, S6: 0.4 };
    const result = await filterChunks('q', doc(8), () => {}, undefined,
      scorer((c) => scores[c.slice(0, 2)] ?? 0.1));
    expect(result.text.match(/S\d\./g)).toEqual(['S1.', 'S4.', 'S6.']);
  });

  it('never prunes when the task needs the whole document', async () => {
    const s = scorer(() => 0, 0.9);
    const text = doc(8);
    const result = await filterChunks('Summarize this', text, () => {}, undefined, s);
    expect(result.text).toBe(text);
    expect(result.generativeTokensSaved).toBe(0);
    expect(s.relevance).not.toHaveBeenCalled();
  });

  it('scores each CSV chunk with its header and forwards the header once', async () => {
    const rows = Array.from({ length: 600 }, (_, i) => `${i},name ${i},some details here`);
    const s = scorer((c) => (c.includes('\n0,') ? 1 : 0));
    const result = await filterChunks('q', ['id,name,details', ...rows].join('\n'), () => {}, undefined, s);
    for (const [, chunk] of vi.mocked(s.relevance).mock.calls) {
      expect(chunk.startsWith('id,name,details\n')).toBe(true);
    }
    expect(result.text.match(/id,name,details/g)).toHaveLength(1);
  });

  it('runs at most eight requests at once', async () => {
    let active = 0;
    let peak = 0;
    const s = scorer(() => 1);
    s.relevance = async () => {
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      return { probability: 1, inputTokens: 1 };
    };
    await filterChunks('q', doc(30), () => {}, undefined, s);
    expect(peak).toBe(8);
  });

  it('stops sending requests after a failure', async () => {
    const s = scorer(() => 1);
    s.relevance = vi.fn(async () => { throw new Error('down'); });
    await expect(filterChunks('q', doc(30), () => {}, undefined, s)).rejects.toThrow('down');
    expect(vi.mocked(s.relevance).mock.calls.length).toBeLessThanOrEqual(8);
  });
});

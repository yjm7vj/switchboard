import { noul } from '@typesafe-ai/sdk';
import { getJevClient } from './jevClient';
import { estimateTokens } from './tokens';

const CHUNK_TOKENS = 500;
const CHUNK_CHARS = CHUNK_TOKENS * 4;
const RELEVANCE_THRESHOLD = 0.75;
const FALLBACK_CHUNKS = 3;
const CONCURRENCY = 8;
const GAP_MARKER = '[...]';

export interface SplitDocument {
  /** CSV header row, repeated for scoring and forwarded once. */
  header?: string;
  chunks: string[];
}

export interface JevProbability {
  probability: number;
  inputTokens: number;
}

export interface ChunkScorer {
  /** Chance that the request can only be answered from the full document. */
  needsWholeDocument(prompt: string, signal?: AbortSignal): Promise<JevProbability>;
  /** Chance that one chunk is relevant to the request. */
  relevance(prompt: string, chunk: string, signal?: AbortSignal): Promise<JevProbability>;
}

export interface ChunkFilterResult {
  text: string;
  chunksTotal: number;
  chunksKept: number;
  generativeTokensSaved: number;
}

/** Splits records on newlines, ignoring newlines inside quoted CSV fields. */
function splitCsvRecords(text: string): string[] {
  const records: string[] = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (text[i] === '\n' && !quoted) {
      records.push(text.slice(start, i));
      start = i + 1;
    }
  }
  records.push(text.slice(start));
  return records.map((r) => r.replace(/\r$/, '')).filter((r) => r.trim());
}

function countDelimiters(record: string, delimiter: string): number {
  return record.replace(/"[^"]*"/g, '').split(delimiter).length - 1;
}

function parseCsv(text: string): { header: string; rows: string[] } | undefined {
  const [header, ...rows] = splitCsvRecords(text);
  if (!header || rows.length < 2) return undefined;
  const isTable = [',', '\t', ';'].some((delimiter) => {
    const expected = countDelimiters(header, delimiter);
    return (
      expected > 0 && rows.slice(0, 10).every((r) => countDelimiters(r, delimiter) === expected)
    );
  });
  return isTable ? { header, rows } : undefined;
}

function parseJsonRows(text: string): string[] | undefined {
  if (!text.trimStart().startsWith('[')) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.map((row) => JSON.stringify(row)) : undefined;
  } catch {
    return undefined;
  }
}

/** Breaks one oversized piece at line, sentence or word boundaries, else at the limit. */
function breakOversized(piece: string): string[] {
  const parts: string[] = [];
  let rest = piece;
  while (rest.length > CHUNK_CHARS) {
    const window = rest.slice(0, CHUNK_CHARS);
    const boundary = ['\n', '. ', ' ']
      .map((mark) => window.lastIndexOf(mark) + mark.length)
      .find((end) => end > CHUNK_CHARS / 2);
    const cut = boundary ?? CHUNK_CHARS;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut);
  }
  if (rest.trim()) parts.push(rest);
  return parts;
}

function pack(pieces: string[], separator: string): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces.flatMap(breakOversized)) {
    if (current && current.length + separator.length + piece.length > CHUNK_CHARS) {
      chunks.push(current);
      current = piece;
    } else {
      current = current ? current + separator + piece : piece;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function splitIntoChunks(contextText: string): SplitDocument {
  const jsonRows = parseJsonRows(contextText);
  if (jsonRows) return { chunks: pack(jsonRows, '\n') };

  const csv = parseCsv(contextText);
  if (csv) return { header: csv.header, chunks: pack(csv.rows, '\n') };

  const paragraphs = contextText.split(/\r?\n\s*\r?\n/).filter((p) => p.trim());
  return { chunks: pack(paragraphs, '\n\n') };
}

/** Promise.all with a concurrency limit. Stops starting work after the first failure. */
async function mapWithLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) {
  const results: R[] = new Array(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index]!);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export const jevScorer: ChunkScorer = {
  async needsWholeDocument(prompt, signal) {
    const { answers, usage } = await getJevClient().systemOne(
      {
        state: { user_prompt: prompt },
        questions: {
          whole: noul('Does answering `user_prompt` require reading an entire document?', {
            true: 'It asks to summarize, translate, rewrite, proofread, count, total, average, compare or list everything in the document',
            false: 'It asks about a specific topic, fact, person, clause or record that a few passages could answer',
          }),
        },
      },
      { signal },
    );
    return { probability: answers.whole.noul, inputTokens: usage.input_tokens ?? 0 };
  },

  async relevance(prompt, chunk, signal) {
    const { answers, usage } = await getJevClient().systemOne(
      {
        state: { user_prompt: prompt, chunk },
        questions: {
          relevant: noul('Is `chunk` directly relevant to answering `user_prompt`?'),
        },
      },
      { signal },
    );
    return { probability: answers.relevant.noul, inputTokens: usage.input_tokens ?? 0 };
  },
};

/**
 * Drops the parts of a long document that do not bear on the prompt.
 * `onJevTokens` fires per call so usage is still counted if a later call fails.
 */
export async function filterChunks(
  prompt: string,
  contextText: string,
  onJevTokens: (tokens: number) => void,
  signal?: AbortSignal,
  scorer: ChunkScorer = jevScorer,
): Promise<ChunkFilterResult> {
  const { header, chunks } = splitIntoChunks(contextText);
  const unpruned: ChunkFilterResult = {
    text: contextText,
    chunksTotal: chunks.length,
    chunksKept: chunks.length,
    generativeTokensSaved: 0,
  };

  // The prompt is resent with every chunk, so a long one costs more than pruning saves.
  if (chunks.length <= FALLBACK_CHUNKS || estimateTokens(prompt) > CHUNK_TOKENS * 2) {
    return unpruned;
  }

  // Pruning would silently corrupt summaries, totals and other whole-document tasks.
  const whole = await scorer.needsWholeDocument(prompt, signal);
  onJevTokens(whole.inputTokens);
  if (whole.probability >= 0.5) return unpruned;

  const scores = await mapWithLimit(chunks, CONCURRENCY, async (chunk) => {
    const result = await scorer.relevance(prompt, header ? `${header}\n${chunk}` : chunk, signal);
    onJevTokens(result.inputTokens);
    return result.probability;
  });

  let kept = scores.flatMap((p, i) => (p >= RELEVANCE_THRESHOLD ? [i] : []));
  if (kept.length === 0) {
    kept = scores
      .map((p, i) => ({ p, i }))
      .sort((a, b) => b.p - a.p)
      .slice(0, FALLBACK_CHUNKS)
      .map(({ i }) => i)
      .sort((a, b) => a - b);
  }
  if (kept.length === chunks.length) return unpruned;

  const lines: string[] = header ? [header] : [];
  kept.forEach((index, position) => {
    const previous = position === 0 ? -1 : kept[position - 1]!;
    if (index !== previous + 1) lines.push(GAP_MARKER);
    lines.push(chunks[index]!);
  });
  if (kept.at(-1) !== chunks.length - 1) lines.push(GAP_MARKER);
  const text = lines.join('\n');

  return {
    text,
    chunksTotal: chunks.length,
    chunksKept: kept.length,
    generativeTokensSaved: Math.max(0, estimateTokens(contextText) - estimateTokens(text)),
  };
}

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleChat, type PipelineDeps } from '@/core/pipeline';
import { readServerEvents } from '@/lib/sse';
import { TokenTracker } from '@/telemetry/tokenTracker';
import type { ChatRequest, ServerEvent } from '@/types';

const longText = 'x'.repeat(8000);
let deps: PipelineDeps;

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  deps = {
    evaluateWithJev: vi.fn(async () => ({
      action: 'DIRECT_ANSWER' as const, answerType: 'boolean' as const, value: true, confidence: 0.97, jevInputTokens: 300,
    })),
    filterChunks: vi.fn(async (_p, _c, onTokens) => {
      onTokens(900);
      return { text: 'kept', chunksTotal: 4, chunksKept: 1, generativeTokensSaved: 1500 };
    }),
    streamLlm: vi.fn(async (_r, onText) => {
      onText('Hel');
      onText('lo');
      return { uncachedInputTokens: 10, cacheReadTokens: 5, cacheWriteTokens: 0, outputTokens: 20, stopReason: 'end_turn' };
    }),
    tracker: new TokenTracker(),
  };
});

async function run(request: ChatRequest): Promise<ServerEvent[]> {
  const events: ServerEvent[] = [];
  await handleChat(request, (e) => events.push(e), undefined, deps);
  return events;
}

describe('handleChat', () => {
  it('returns a card without calling the LLM', async () => {
    const events = await run({ prompt: 'Is this spam?' });
    expect(events.map((e) => e.event)).toEqual(['jev_card', 'telemetry']);
    expect(deps.streamLlm).not.toHaveBeenCalled();
  });

  it('spends no Jev tokens on obvious writing requests', async () => {
    const events = await run({ prompt: 'Write a poem' });
    expect(events.map((e) => e.event)).toEqual(['llm_chunk', 'llm_chunk', 'telemetry']);
    expect(deps.evaluateWithJev).not.toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({ data: { request: { jevInputTokens: 0, llmInputTokens: 15 } } });
  });

  it('forwards only the kept text of a long document', async () => {
    const events = await run({ prompt: 'What are the terms?', contextText: longText });
    expect(vi.mocked(deps.streamLlm).mock.calls[0]![0]).toMatchObject({ contextText: 'kept', excerpts: true });
    expect(events.at(-1)).toMatchObject({ data: { request: { route: 'filtered_llm', jevInputTokens: 900 } } });
  });

  it('forceLlm bypasses Jev and sends the full document', async () => {
    await run({ prompt: 'Is it valid?', contextText: longText, forceLlm: true });
    expect(deps.filterChunks).not.toHaveBeenCalled();
    expect(vi.mocked(deps.streamLlm).mock.calls[0]![0]).toMatchObject({ contextText: longText, explain: true });
  });

  it('cancels the claimed saving once a card is explained', async () => {
    await run({ prompt: 'Is this spam?' });
    const events = await run({ prompt: 'Is this spam?', forceLlm: true });
    expect(events.at(-1)).toMatchObject({ data: { session: { estimatedTokensSaved: 0 } } });
  });

  it('falls back to the LLM with the full document when Jev fails', async () => {
    deps.filterChunks = vi.fn(async () => { throw new Error('down'); });
    const events = await run({ prompt: 'What are the terms?', contextText: longText });
    expect(vi.mocked(deps.streamLlm).mock.calls[0]![0]).toMatchObject({ contextText: longText, excerpts: false });
    expect(events.at(-1)).toMatchObject({ data: { request: { jevUnavailable: true } } });
  });

  it('raises the threshold once over a quarter of cards need explaining', async () => {
    for (let i = 0; i < 20; i++) await run({ prompt: 'Is this spam?' });
    expect(deps.tracker.currentThreshold()).toBe(0.9);
    for (let i = 0; i < 6; i++) await run({ prompt: 'Is this spam?', forceLlm: true });
    expect(deps.tracker.currentThreshold()).toBe(0.94);
  });
});

describe('readServerEvents', () => {
  it('reassembles events split at any byte, including inside characters', async () => {
    const bytes = new TextEncoder().encode(
      'event: llm_chunk\ndata: {"text":"caf\u00e9 \ud83d\ude00"}\n\nevent: error\ndata: {"message":"x"}\n\n',
    );
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const byte of bytes) c.enqueue(Uint8Array.of(byte));
        c.close();
      },
    });
    const events: ServerEvent[] = [];
    for await (const e of readServerEvents(body)) events.push(e);
    expect(events).toEqual([
      { event: 'llm_chunk', data: { text: 'caf\u00e9 \ud83d\ude00' } },
      { event: 'error', data: { message: 'x' } },
    ]);
  });
});

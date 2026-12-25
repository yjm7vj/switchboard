import Anthropic from '@anthropic-ai/sdk';
import { LlmConfigError } from '@/core/llmEscalator';
import { handleChat } from '@/core/pipeline';
import { MAX_CONTEXT_CHARS, MAX_PROMPT_CHARS, type ChatRequest, type ServerEvent } from '@/types';

export const runtime = 'nodejs';

function parseBody(body: unknown): ChatRequest | string {
  if (typeof body !== 'object' || body === null) return 'Send a JSON object.';
  const { prompt, contextText, forceLlm, confidenceThreshold, sessionId } = body as Record<
    string,
    unknown
  >;

  if (typeof prompt !== 'string' || !prompt.trim()) return 'Enter a prompt.';
  if (prompt.length > MAX_PROMPT_CHARS) return 'The prompt is too long. Attach long text instead.';
  if (contextText !== undefined && typeof contextText !== 'string') {
    return 'contextText must be a string.';
  }
  if (contextText && contextText.length > MAX_CONTEXT_CHARS) {
    return `The attached text is over ${MAX_CONTEXT_CHARS.toLocaleString('en-US')} characters.`;
  }
  if (forceLlm !== undefined && typeof forceLlm !== 'boolean') return 'forceLlm must be a boolean.';
  if (
    confidenceThreshold !== undefined &&
    (typeof confidenceThreshold !== 'number' || !(confidenceThreshold >= 0.5 && confidenceThreshold <= 1))
  ) {
    return 'confidenceThreshold must be a number from 0.5 to 1.';
  }
  if (sessionId !== undefined && (typeof sessionId !== 'string' || sessionId.length > 64)) {
    return 'sessionId must be a string of at most 64 characters.';
  }
  return { prompt, contextText, forceLlm, confidenceThreshold, sessionId };
}

function describeError(error: unknown): string {
  if (error instanceof LlmConfigError) {
    return 'No LLM model is set. Add LLM_MODEL to .env.local and restart the server.';
  }
  if (error instanceof Anthropic.AuthenticationError) {
    return 'The LLM rejected the API key. Check LLM_API_KEY in .env.local.';
  }
  if (error instanceof Anthropic.RateLimitError) {
    return 'The LLM is rate limited. Wait a moment, then try again.';
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return 'Could not reach the LLM. Check your connection, then try again.';
  }
  if (error instanceof Anthropic.APIError) {
    return `The LLM returned an error (${error.status ?? 'unknown'}). See the server log.`;
  }
  // Thrown before any request when no credentials are configured.
  if (error instanceof Anthropic.AnthropicError) {
    return 'The LLM is not set up. Add LLM_API_KEY to .env.local and restart the server.';
  }
  return 'Something went wrong. See the server log.';
}

export async function POST(request: Request): Promise<Response> {
  // Requiring JSON makes browsers preflight cross-site calls, so other sites cannot spend the keys.
  if (!request.headers.get('content-type')?.startsWith('application/json')) {
    return Response.json({ error: 'Send application/json.' }, { status: 415 });
  }

  const parsed = parseBody(await request.json().catch(() => null));
  if (typeof parsed === 'string') return Response.json({ error: parsed }, { status: 400 });

  const encoder = new TextEncoder();
  const abort = new AbortController();
  request.signal.addEventListener('abort', () => abort.abort());

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = ({ event, data }: ServerEvent) => {
        if (abort.signal.aborted) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      try {
        await handleChat(parsed, emit, abort.signal);
      } catch (error) {
        if (!abort.signal.aborted) {
          console.error('Chat request failed:', error);
          emit({ event: 'error', data: { message: describeError(error) } });
        }
      } finally {
        if (!abort.signal.aborted) controller.close();
      }
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
    },
  });
}

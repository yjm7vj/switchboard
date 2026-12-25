'use client';

import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { ChatFeed, type Turn } from './ChatFeed';
import { SavingsToast } from './SavingsToast';
import { readServerEvents } from '@/lib/sse';
import { MAX_CONTEXT_CHARS, type ChatRequest, type SessionTotals } from '@/types';

interface Attachment {
  name: string;
  text: string;
}

export function Chat() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [attachError, setAttachError] = useState('');
  const [totals, setTotals] = useState<SessionTotals | null>(null);
  const [busy, setBusy] = useState(false);
  const sessionId = useRef('');
  const abort = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [turns.length]);

  useEffect(() => () => abort.current?.abort(), []);

  function update(id: string, change: (turn: Turn) => Partial<Turn>) {
    setTurns((all) => all.map((t) => (t.id === id ? { ...t, ...change(t) } : t)));
  }

  async function send(prompt: string, context: Attachment | null, isExplanation = false) {
    const id = crypto.randomUUID();
    sessionId.current ||= crypto.randomUUID();
    setBusy(true);
    setTurns((all) => [
      ...all,
      {
        id,
        prompt,
        contextText: context?.text,
        contextName: context?.name,
        isExplanation,
        status: 'pending',
        text: '',
        explained: false,
      },
    ]);

    const controller = new AbortController();
    abort.current = controller;
    try {
      const request: ChatRequest = {
        prompt,
        contextText: context?.text,
        forceLlm: isExplanation,
        sessionId: sessionId.current,
      };
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const failure = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(failure?.error ?? `The server returned an error (${response.status}).`);
      }

      for await (const { event, data } of readServerEvents(response.body)) {
        if (event === 'llm_chunk') update(id, (t) => ({ text: t.text + data.text }));
        else if (event === 'jev_card') update(id, () => ({ card: data }));
        else if (event === 'error') update(id, () => ({ error: data.message }));
        else {
          update(id, () => ({ telemetry: data.request }));
          setTotals(data.session);
        }
      }
    } catch (error) {
      const message = controller.signal.aborted
        ? 'Stopped.'
        : error instanceof TypeError
          ? 'Lost the connection to the server. Try again.'
          : (error as Error).message;
      update(id, () => ({ error: message }));
    } finally {
      update(id, () => ({ status: 'done' }));
      setBusy(false);
    }
  }

  function submit() {
    const prompt = draft.trim();
    if (!prompt || busy) return;
    setDraft('');
    void send(prompt, attachment);
  }

  function explain(turn: Turn) {
    update(turn.id, () => ({ explained: true }));
    const context = turn.contextText
      ? { name: turn.contextName ?? 'Attached text', text: turn.contextText }
      : null;
    void send(turn.prompt, context, true);
  }

  async function attach(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const text = await file.text();
    if (text.includes('\u0000')) {
      setAttachError(`${file.name} is not a text file. Attach text, Markdown, CSV, JSON or code.`);
    } else if (text.length > MAX_CONTEXT_CHARS) {
      setAttachError(`${file.name} is over ${MAX_CONTEXT_CHARS.toLocaleString()} characters.`);
    } else if (!text.trim()) {
      setAttachError(`${file.name} is empty.`);
    } else {
      setAttachError('');
      setAttachment({ name: file.name, text });
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  }

  return (
    <div className="app">
      <header>
        <h1>Switchboard</h1>
        <SavingsToast totals={totals} />
      </header>

      <main>
        {turns.length === 0 ? (
          <div className="empty">
            <h2>Ask anything</h2>
            <p>
              Yes/no and rating questions get an instant answer from Jev. Everything else is written
              by the Chat LLM. Each message is answered on its own.
            </p>
          </div>
        ) : (
          <ChatFeed turns={turns} busy={busy} onExplain={explain} />
        )}
        <div ref={end} />
      </main>

      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {attachError && (
          <p className="error" role="alert">
            {attachError}
          </p>
        )}
        {attachment && (
          <p className="attachment">
            <span>{attachment.name}</span>
            <button type="button" className="link" onClick={() => setAttachment(null)}>
              Remove
            </button>
          </p>
        )}
        <textarea
          aria-label="Your prompt"
          placeholder="Is this review positive? Write a haiku. Find the refund terms…"
          rows={2}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="actions">
          <input ref={fileInput} type="file" hidden onChange={attach} />
          <button type="button" className="secondary" onClick={() => fileInput.current?.click()}>
            Attach text file
          </button>
          {busy ? (
            <button type="button" className="primary" onClick={() => abort.current?.abort()}>
              Stop
            </button>
          ) : (
            <button type="submit" className="primary" disabled={!draft.trim()}>
              Send
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

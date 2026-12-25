import Markdown from 'react-markdown';
import { JevDecisionCard } from './JevDecisionCard';
import type { JevCard, RequestTelemetry } from '@/types';

export interface Turn {
  id: string;
  prompt: string;
  contextText?: string;
  contextName?: string;
  /** True when this turn explains an earlier decision card. */
  isExplanation: boolean;
  status: 'pending' | 'done';
  text: string;
  card?: JevCard;
  telemetry?: RequestTelemetry;
  error?: string;
  explained: boolean;
}

function describeRoute(t: RequestTelemetry): string {
  if (t.route === 'jev') return `Answered by Jev, ${t.jevInputTokens.toLocaleString()} tokens`;
  const total = (t.llmInputTokens + t.llmOutputTokens).toLocaleString();
  const parts = [`Answered by Chat LLM, ${total} tokens`];
  if (t.route === 'filtered_llm') {
    parts.push(`read ${t.chunksKept} of ${t.chunksTotal} sections picked by Jev`);
  }
  if (t.jevUnavailable) parts.push('Jev was unavailable');
  return parts.join(' · ');
}

interface Props {
  turns: Turn[];
  busy: boolean;
  onExplain: (turn: Turn) => void;
}

export function ChatFeed({ turns, busy, onExplain }: Props) {
  return (
    <ol className="feed">
      {turns.map((turn) => (
        <li key={turn.id}>
          <div className="prompt">
            {turn.isExplanation && <span className="prompt-note">Explain why: </span>}
            {turn.prompt}
            {turn.contextName && <span className="prompt-file">{turn.contextName}</span>}
          </div>
          <div className="answer" aria-busy={turn.status === 'pending'}>
            {turn.card && (
              <JevDecisionCard
                card={turn.card}
                explained={turn.explained}
                disabled={busy}
                onExplain={() => onExplain(turn)}
              />
            )}
            {turn.text && (
              <div className="prose">
                <Markdown>{turn.text}</Markdown>
              </div>
            )}
            {turn.status === 'pending' && !turn.text && !turn.card && (
              <p className="working" role="status">
                Working on it…
              </p>
            )}
            {turn.error && (
              <p className="error" role="alert">
                {turn.error}
              </p>
            )}
            {turn.telemetry && (
              <p className={`route route-${turn.telemetry.route === 'jev' ? 'jev' : 'llm'}`}>
                {describeRoute(turn.telemetry)}
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

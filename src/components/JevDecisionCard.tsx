import type { JevCard } from '@/types';

interface Props {
  card: JevCard;
  explained: boolean;
  disabled: boolean;
  onExplain: () => void;
}

export function JevDecisionCard({ card, explained, disabled, onExplain }: Props) {
  // Round down so the card never shows 100% for something less certain.
  const percent = Math.floor(card.confidence * 100);
  const answer =
    card.answerType === 'boolean' ? (card.value ? 'Yes' : 'No') : Number(card.value).toFixed(1);

  return (
    <section className="card" aria-label="Quick answer">
      <p className="card-answer">
        {answer}
        {card.answerType === 'score' && <span className="card-scale"> / 5</span>}
      </p>
      <div className="card-confidence">
        <div className="meter" aria-hidden="true">
          <span style={{ width: `${percent}%` }} />
        </div>
        <span>{percent}% confidence</span>
      </div>
      <div className="card-footer">
        <span>About {card.tokensSaved.toLocaleString()} LLM tokens saved</span>
        {!explained && (
          <button type="button" className="link" onClick={onExplain} disabled={disabled}>
            Explain why with Chat LLM
          </button>
        )}
      </div>
    </section>
  );
}

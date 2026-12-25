import type { SessionTotals } from '@/types';

export function SavingsToast({ totals }: { totals: SessionTotals | null }) {
  if (!totals) return null;
  const usd = totals.estimatedNetSavingsUsd;
  const money = `${usd < 0 ? '-' : ''}$${Math.abs(usd).toFixed(4)}`;

  return (
    <p className="savings" title="Estimates for this session, after the cost of Jev">
      <strong>{totals.estimatedTokensSaved.toLocaleString()}</strong> tokens saved, {money} net
    </p>
  );
}

import { useMemo, useState } from 'react';
import { prescriptionSchema, recommend } from '@dialed/shared';
import { useTraining } from '../lib/Training';
import { isSetComplete } from '../lib/models';

const FALLBACK_NOTES = {
  not_configured: 'AI explanations aren’t turned on for this app.',
  rate_limited: 'Too many AI requests in the last minute. Try again shortly.',
  invalid_output: 'The AI answer didn’t pass our checks.',
  failed: 'Couldn’t reach the AI.',
};

export default function Recommendation({ workout, exercise, onApply, synced = true }) {
  const { rows, api, online } = useTraining();
  const decision = useMemo(() => {
    if (!prescriptionSchema.safeParse(exercise.prescription).success) return null;
    return recommend(exercise, rows.filter(row => row.state !== 'conflict' && row.state !== 'invalid').map(row => row.workout).filter(value => value.id !== workout.id));
  }, [exercise, rows, workout.id]);
  const [result, setResult] = useState(null);
  const [pending, setPending] = useState(null);
  const signature = JSON.stringify(decision) + JSON.stringify(exercise.prescription) + exercise.id + workout.id;
  const explanation = result?.signature === signature ? result.value : null;
  const busy = pending === signature;
  const canApply = exercise.sets.some(set => !isSetComplete(set) && !set.warmup && set.weight === null);

  async function explain() {
    setPending(signature);
    try {
      const value = await api.explain(workout.id, exercise.id);
      setResult({ signature, value });
    } catch {
      setResult({ signature, value: { explanation: decision.reason, source: 'rules', reason: 'failed' } });
    } finally { setPending(value => value === signature ? null : value); }
  }

  // When the AI can't answer, say so instead of quietly showing the same rule text again.
  const unavailable = explanation?.source === 'rules' ? FALLBACK_NOTES[explanation.reason] ?? FALLBACK_NOTES.failed : null;
  const canRetry = unavailable && explanation.reason !== 'not_configured';
  const buttonLabel = busy ? 'Explaining…' : explanation?.source === 'ai' ? 'AI explanation shown' : unavailable ? canRetry ? 'Try AI again' : 'AI explanation unavailable' : 'Explain with AI';

  if (!decision) return <aside className="recommendation"><details className="recommendation-disclosure"><summary><span className="sr-only">Weight suggestion: </span><span className="recommendation-chip muted-chip">No suggestion</span><span className="recommendation-why" aria-hidden="true">Why?</span></summary><div className="recommendation-content"><p>Check this exercise’s targets in its options to see a suggested working weight.</p></div></details></aside>;
  const actionLabel = { baseline: 'Starting point', hold: 'Keep weight', increase: 'Increase', decrease: 'Reduce', unsupported: 'Choose weight' }[decision.action];
  const arrow = { increase: ' ↑', decrease: ' ↓' }[decision.action] ?? '';
  // Collapsed, the suggestion is one chip beside the targets; "Why?" opens the reasoning.
  return <aside className="recommendation" aria-label={`Weight suggestion for ${exercise.snapshot.name}`}>
    <details className="recommendation-disclosure"><summary><span className="sr-only">Weight suggestion: {actionLabel}{decision.proposedKg !== null ? `, ${decision.proposedKg} kg` : ''}. </span><span className="recommendation-chip" aria-hidden="true">{decision.proposedKg !== null ? `Next ${decision.proposedKg} kg${arrow}` : actionLabel}</span><span className="recommendation-why" aria-hidden="true">Why?</span></summary>
    <div className="recommendation-content">
    <div className="row between wrap"><strong>{decision.proposedKg === null ? decision.action === 'unsupported' ? 'Choose your working weight' : 'Find your starting weight' : `${decision.proposedKg} kg`}</strong>{decision.proposedKg !== null && <button type="button" className="button small" disabled={!canApply} onClick={() => onApply(decision.proposedKg)}>{canApply ? 'Fill empty weights' : 'Weights already entered'}</button>}</div>
    <p aria-live="polite">{explanation?.explanation ?? decision.reason}</p>
    {decision.evidence.length > 0 && <details><summary>Previous performance{decision.previousKg !== null ? ` · ${decision.previousKg} kg` : ''}</summary>{decision.evidence.map(evidence => <p key={evidence.sessionId}>{new Date(evidence.completedAt).toLocaleDateString()}: {evidence.sets.map(set => `${set.weight} kg × ${set.reps}${set.rir !== null ? ` (${set.rir} RIR)` : ''}`).join(' · ')}</p>)}</details>}
    {online && workout.version > 0 && synced && <button type="button" className="text-button" disabled={busy || explanation?.source === 'ai' || (unavailable && !canRetry)} onClick={explain}>{buttonLabel}</button>}
    <small className="muted" role={unavailable ? 'status' : undefined}>{explanation?.source === 'ai' ? 'AI explains how this weight was calculated.' : unavailable ? `${unavailable} Showing the explanation based on your logged working sets.` : 'Based on your logged working sets.'}</small>
    </div></details>
  </aside>;
}

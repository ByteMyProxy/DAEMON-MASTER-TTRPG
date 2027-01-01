import { drugStatNotes, drugTerms, type DrugEffects } from '@shared/rules/drugEffects';

/** #612: what street drugs and addictions do to a check before it is rolled. The server applies them itself. */
export function DrugNotes({ effects, skill, stat }: { effects: DrugEffects; skill?: string; stat?: string }) {
  const lines = [
    ...(skill ? drugTerms(effects, skill).map((t) => `${t.value > 0 ? '+' : ''}${t.value} ${t.label}`) : []),
    ...(stat ? drugStatNotes(effects, stat).map((note) => `${stat}: ${note}`) : []),
  ];
  if (lines.length === 0) return null;
  return <div className="text-xs text-text-muted" aria-label="Street drugs on this check">{lines.map((line) => <div key={line}>{line}</div>)}</div>;
}

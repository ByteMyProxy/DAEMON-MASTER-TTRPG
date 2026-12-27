import { AreaAttackOutcome } from '@/components/combat/AreaAttackOutcome';
import { AttackOutcome } from '@/components/combat/AttackOutcome';
import { SuppressionOutcome } from '@/components/combat/SuppressionOutcome';
import { resultTag } from '@/lib/combatLog';
import { useCombatStore } from '@/state/combatStore';
import { Panel } from './Panel';

/** #784: what the last Action did, die by die. It stays until the next one, marked as soon as that one is being set up. */
export function LastResult({ campaignId }: { campaignId: string }) {
  const last = useCombatStore((s) => s.last);
  const result = last?.result ?? null;
  const tag = resultTag(result);
  return (
    <Panel title="Last result" className="max-h-[50%] shrink-0" aside={last?.old && <span className="text-xs text-muted-foreground">from before</span>}>
      <div className={`min-h-28 space-y-2 overflow-y-auto p-3 text-sm ${last?.old ? 'opacity-60' : ''}`} data-old={last?.old || undefined}>
        {!last && <p className="text-muted-foreground">Nothing yet.</p>}
        {tag && <p className="font-display text-3xl font-bold leading-none text-accent-foreground">{tag}</p>}
        {/* Its own text starts with who did it, at whom and with what; the parts below leave that out */}
        {last && result && ('suppression' in result || 'area' in result || ('attack' in result && result.defense)) && <p className="break-words font-semibold">{last.text.split(': ')[0]}</p>}
        {last && (result && 'suppression' in result ? <SuppressionOutcome campaignId={campaignId} result={result} />
          : result && 'area' in result ? <AreaAttackOutcome result={result} />
            : result && 'attack' in result && result.defense ? <AttackOutcome result={result} />
              : <p className="break-words" aria-live="polite">{last.text}</p>)}
      </div>
    </Panel>
  );
}

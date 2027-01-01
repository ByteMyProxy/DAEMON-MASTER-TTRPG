import { useMemo } from 'react';
import { queueRows, type QueueRow } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { iceQueue, unrolledRunners } from '@shared/netrunning/rules';
import { isRunnerId } from '@shared/types/netrun';
import type { EncounterView } from '@shared/types/combat';

const programKind = (i: { id: string; own?: boolean }) => (i.own ? 'Your Black ICE' : i.id.startsWith('demon-') ? 'Demon' : isRunnerId(i.id) ? 'Netrunner' : 'Black ICE');

function Turn({ initiative, name, note, active, defeated, title, testId }: {
  initiative: number | null; name: string; note?: string; active?: boolean; defeated?: boolean; title?: string; testId?: string;
}) {
  const look = active ? 'bg-primary text-primary-foreground font-bold' : defeated ? 'bg-surface-raised text-muted-foreground' : 'bg-surface-raised text-foreground';
  return (
    <li data-testid={testId} aria-current={active ? 'true' : undefined} title={title} className={`flex min-h-10 min-w-36 max-w-64 flex-1 items-center gap-2 px-3 text-sm ${look}`}>
      <span className="font-display text-xl font-bold leading-none">{initiative ?? '—'}</span>
      <span className={`min-w-0 truncate ${defeated ? 'line-through' : ''}`}>{name}</span>
      {note && <span className={`shrink-0 text-xs ${active ? '' : 'text-muted-foreground'}`}>{note}</span>}
    </li>
  );
}

const noteOf = (r: QueueRow, held: readonly string[]): string | undefined => (
  r.defeated ? 'down' : r.kind === 'player' ? (r.refMissing ? '(you) REF needed' : '(you)') : r.refMissing ? 'REF needed' : held.includes(r.id) ? 'ambush' : r.defense ? 'Defense' : undefined);

/** #589 */
const placeOf = (r: QueueRow): string | false => r.top !== undefined && (r.top === 'now' ? 'Placed on top of the queue' : 'On top of the queue from the next Round on');

/** Who acts when (#469): the server's queue. What a netrun brings (Black ICE, Demons, Netrunners) acts first (#562, #576). */
export function TurnOrder({ encounter }: { encounter: EncounterView }) {
  const dive = useNetrunningStore((s) => s.state);
  const rows = useMemo(() => queueRows(encounter).filter((r) => !r.vehicle), [encounter]); // #590: a vehicle has no Turn
  const ice = useMemo(() => {
    if (!dive?.active) return [];
    const rolled = rows.flatMap((r) => r.initiative ?? []);
    return iceQueue(dive, rolled.length > 0 ? Math.max(...rolled) : null, unrolledRunners(dive.netrunners, encounter.combatants));
  }, [encounter, dive, rows]);
  const held = encounter.round === null ? encounter.ambush?.held ?? [] : [];
  return (
    <ol aria-label="Turn order" className="flex max-h-24 shrink-0 flex-wrap gap-1.5 overflow-y-auto px-3 pt-3">
      {ice.map((i) => <Turn key={i.id} testId="ice-row" initiative={i.initiative} name={i.name} note={programKind(i)} />)}
      {rows.map((r) => (
        <Turn
          key={r.id} initiative={r.initiative} name={r.name} active={r.isActive} defeated={r.defeated} note={[noteOf(r, held), !r.defeated && r.top && (r.top === 'now' ? 'on top' : 'top next Round')].filter(Boolean).join(', ') || undefined}
          title={[r.name, placeOf(r), r.tie_breaks.length > 0 && `Tie-break rolls: ${r.tie_breaks.join(', ')}`].filter(Boolean).join('. ')}
        />
      ))}
    </ol>
  );
}

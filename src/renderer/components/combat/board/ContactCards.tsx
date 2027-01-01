import { useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { currentPair, woundLabel } from '@/pages/combatHelpers';
import { queueRows, useCombatStore, type QueueRow } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { injuryNames, isSuffered } from '@shared/combat/injuries';
import type { CombatantView, EncounterView } from '@shared/types/combat';
import { isWreck, ridersOf, vehicleOf } from '@shared/combat/vehicleTarget';
import { unitOf } from '@/lib/damageText';
import { AddNpc } from './AddNpc';
import { AddVehicle } from './AddVehicle';
import { CONTACTS_ID, DetailsButton } from './CombatantDetails';
import { HpBar, Panel } from './Panel';

/** More contacts than this: small cards without a picture (an invented number). */
export const CROWDED_FROM = 9;

/** Everybody but the player, in the order of their Turns; the defeated last. */
export function contactOrder(rows: readonly QueueRow[]): QueueRow[] {
  const others = rows.filter((r) => r.kind !== 'player');
  return [...others.filter((r) => !r.defeated), ...others.filter((r) => r.defeated)];
}

function Silhouette({ row }: { row: QueueRow }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 120 70" preserveAspectRatio="xMidYMax meet" className="h-16 w-full shrink-0 border-b border-border bg-void">
      {/* Wider than the picture: the lines fill whatever width the card has */}
      <path d="M-200 69H320M-200 35H320M-140 0V70M-100 0V70M-60 0V70M-20 0V70M20 0V70M60 0V70M100 0V70M140 0V70M180 0V70M220 0V70M260 0V70" className="stroke-secondary" />
      {row.defeated ? (
        <path d="M8 69c4-9 12-13 26-13h38l4-3c3-7 9-10 16-8 8 2 12 8 10 15-1 5-4 8-8 9z" className="fill-input" opacity=".6" />
      ) : row.vehicle ? (
        <path d="M12 58V44l14-4 12-14h36l14 14 20 5v13h-8a9 9 0 0 1-18 0H44a9 9 0 0 1-18 0zM42 30l-8 10h22V30zM61 30v10h18l-9-10z" fillRule="evenodd" className="fill-input" />
      ) : row.defense ? (
        <path d="M40 70l6-22h28l6 22zM46 30h26v16H46zM72 34h26v7H72z" className="fill-input" />
      ) : (
        <>
          <path d="M34 70c2-16 9-22 18-24l1-6c-5-4-6-10-5-17 1-8 6-12 12-12s11 4 12 12c1 7 0 13-5 17l1 6c9 2 16 8 18 24z" className="fill-input" />
          <path d="M49 24h22v5H49z" className="fill-neon-cyan" />
        </>
      )}
      {row.shield?.in_hand && row.shield.current > 0 && <path d="M64 26h36v44H64zM69 32h26v7H69z" className="fill-primary/40 stroke-neon-cyan" />}
    </svg>
  );
}

const spText = ({ head, body }: CombatantView['armor']) => (
  head.current === body.current && head.max === body.max ? `SP ${body.current}/${body.max}` : `SP H ${head.current}/${head.max} B ${body.current}/${body.max}`);

/** What stands out about somebody, the most pressing first. */
function notes(row: QueueRow, c: CombatantView, { ambush, fears, combatants }: { ambush: boolean } & Pick<EncounterView, 'fears' | 'combatants'>): string[] {
  const inside = vehicleOf(c, combatants); // #590
  if (c.vehicle) {
    const [riders, top] = [false, true].map((on) => ridersOf(c.id, combatants).filter((r) => (r.outside === true) === on).map((r) => `${r.name}${r.driving ? ' (drives)' : ''}`));
    return [...(isWreck(c) ? [] : [c.vehicle.moving ? 'Moving' : 'Standing still']), ...(riders.length > 0 ? [`Inside: ${riders.join(', ')}`] : []), ...(top.length > 0 ? [`On top: ${top.join(', ')}`] : []), ...(row.condition ? [row.condition] : [])];
  }
  const { shield } = c;
  const injuries = c.critical_injuries.filter(isSuffered);
  const weapon = (word: string, has: (w: NonNullable<CombatantView['weapons']>['melee']) => boolean | undefined) => (['ranged', 'melee'] as const)
    .filter((k) => c.weapons && has(c.weapons[k])).map((k) => `${k} weapon ${word}`);
  return [
    ...(fears?.some((f) => f.of === c.id) ? ['You fear them: -2'] : []), ...(fears?.some((f) => f.by === c.id) ? ['Fears you: -2'] : []), // #626
    ...(inside && !c.driving ? [`${c.outside ? 'On top of' : 'In'} ${inside.name}`] : []), ...(ambush ? ['Attack from the ambush'] : []), ...(row.refMissing ? ['REF needed'] : []), ...(row.condition ? [row.condition] : []), ...(row.mustTakeCover ? ['Has to get to cover'] : []),
    ...(shield && !shield.kind ? [shield.current === 0 ? `${shield.name} destroyed` : `${shield.name} HP ${shield.current}/${shield.max} ${shield.in_hand ? 'in hand' : 'not in hand'}`] : []),
    ...(injuries.length > 0 ? [`Injured: ${injuryNames(injuries)}`] : []), ...weapon('jammed', (w) => w.jammed), ...weapon('not in hand', (w) => w.dropped),
  ];
}

/** #784: who is in the fight, and at whom the next Action goes. */
export function ContactCards({ campaignId, encounter }: { campaignId: string; encounter: EncounterView | null }) {
  const actorId = useCombatStore((s) => s.actorId);
  const targetId = useCombatStore((s) => s.targetId);
  const { setTarget, startCombat, endCombat } = useCombatStore.getState();
  const defenses = useNetrunningStore((s) => s.defenses);
  const rows = useMemo(() => contactOrder(queueRows(encounter)), [encounter]);
  const crowded = rows.length >= CROWDED_FROM;
  const { target } = currentPair(encounter, actorId, targetId, defenses);
  const held = encounter?.round === null ? encounter.ambush?.held ?? [] : [];
  return (
    <Panel
      title="Contacts" id={CONTACTS_ID} className="shrink-0"
      aside={(
        <span className="flex flex-wrap items-center gap-2">
          {rows.length > 0 && <span className="text-xs text-muted-foreground">Click one to target it</span>}
          <AddNpc campaignId={campaignId} />
          <AddVehicle campaignId={campaignId} encounter={encounter} />
          <Button size="sm" variant="outline" onClick={() => { void startCombat(campaignId); }}>New Combat</Button>
          <Button size="sm" variant="outline" disabled={!encounter} onClick={() => { void endCombat(campaignId); }}>End Combat</Button>
        </span>
      )}
    >
      {rows.length === 0 && <p className="p-3 text-sm text-muted-foreground">{encounter ? 'Nobody else is here yet. Add an NPC.' : 'No fight. Start one with New Combat, or add an NPC.'}</p>}
      {encounter && rows.length > 0 && (
        <ul className={`grid max-h-80 gap-2 overflow-y-auto p-2 ${crowded ? 'grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(12rem,1fr))]'}`}>
          {rows.map((row) => {
            const c = encounter.combatants.find((x) => x.id === row.id)!;
            const targeted = c.id === target?.id;
            return (
              <li key={row.id} className={`relative flex border-2 ${targeted ? 'border-primary bg-surface-bright' : 'border-border bg-surface-raised hover:border-input'} ${row.defeated ? 'opacity-70' : ''}`}>
                <button
                  type="button" aria-pressed={targeted} disabled={row.defeated} onClick={() => setTarget(row.id)}
                  className="flex w-full min-w-0 flex-col pb-7 text-left disabled:cursor-default"
                >
                  {!crowded && <Silhouette row={row} />}
                  <span className="flex min-w-0 flex-col gap-1 px-2 pt-1.5 text-xs">
                    <span className={`truncate font-display text-lg font-bold leading-tight text-accent-foreground ${row.defeated ? 'line-through' : ''}`} title={row.name}>{row.name}</span>
                    <span className="flex flex-wrap justify-between gap-x-2">
                      <span className="font-semibold">{c.hp ? `${row.hp.current}/${row.hp.max} ${unitOf(c)}` : 'HP unknown'}</span>
                      <span>{spText(c.armor)}</span>
                    </span>
                    <HpBar hp={row.hp} />
                    <span className="text-text-secondary">{row.defeated ? (c.vehicle ? 'Out of the fight' : 'Defeated') : c.vehicle ? (isWreck(c) ? 'Destroyed: no cover, does not move' : 'Vehicle') : c.hp && woundLabel(row.hp.current, row.hp.max)}</span>
                    {!row.defeated && notes(row, c, { ambush: held.includes(row.id), fears: encounter.fears, combatants: encounter.combatants }).map((n) => <span key={n} className="text-warning">{n}</span>)}
                  </span>
                </button>
                <DetailsButton
                  campaignId={campaignId} encounter={encounter} id={row.id} status={null}
                  className="absolute bottom-0.5 right-0.5 h-6 px-2 text-xs text-text-secondary" aria-label={`Details of ${row.name}`}
                >Details</DetailsButton>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

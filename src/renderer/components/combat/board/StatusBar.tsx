import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { conditionLine } from '@/lib/grapple';
import { getWoundBadge, restState } from '@/pages/combatHelpers';
import { isWaiting, turnKey } from '@/lib/enemyTurn';
import { useCombatStore } from '@/state/combatStore';
import { useEnemyTurnStore } from '@/state/enemyTurnStore';
import { ENEMY_TURN_ERRORS } from '@shared/combat/enemyTurn';
import { actionNow } from '@shared/combat/attackAction';
import { DYING_ERRORS } from '@shared/combat/dying';
import { FIRE_ERRORS } from '@shared/combat/fireModes';
import { injuryEffectActive } from '@shared/combat/rules';
import type { CombatStatus, EncounterView } from '@shared/types/combat';
import { DetailsButton } from './CombatantDetails';
import { MovedField } from './MovedField';
import { HpBar } from './Panel';
import { UndoTurn } from './UndoTurn';

/** What is left of the character's Action in this Round. */
export function actionLeft(encounter: EncounterView | null): string {
  if (!encounter || encounter.round === null) return '—';
  const own = encounter.combatants.find((c) => c.kind === 'player');
  if (own?.no_action) return 'lost to an injury'; // #533
  const used = actionNow(own?.turn_action ?? null, encounter.round);
  return used === null ? '1 left' : used.more ? '1 more attack' : 'used';
}

const Fact = ({ label, value }: { label: string; value: string | number }) => (
  <span className="text-muted-foreground">{label} <b className="text-accent-foreground">{value}</b></span>
);

/** #784: the line that is always in sight. */
export function StatusBar({ campaignId, name, status, encounter, children }: {
  campaignId: string; name: string; status: CombatStatus | null; encounter: EncounterView | null; /** More buttons, before End Turn. */ children?: ReactNode;
}) {
  const nextTurn = useCombatStore((s) => s.nextTurn);
  const round = encounter?.round ?? null;
  const active = encounter?.combatants.find((c) => c.id === encounter.active_combatant_id);
  const own = encounter?.combatants.find((c) => c.kind === 'player');
  const wound = status && getWoundBadge(status.hp.current, status.hp.max);
  const injuries = status?.critical_injuries.filter((i) => !i.treated && injuryEffectActive(i)).length ?? 0;
  const conditions = own && encounter
    ? [conditionLine(own, (id) => encounter.combatants.find((c) => c.id === id)?.name ?? '?'), own.must_take_cover && !own.defeated && 'Has to get to cover'].filter(Boolean).join(' · ') : '';
  const blast = !!encounter?.blast;
  const waiting = isWaiting(encounter);
  const key = turnKey(encounter);
  const due = active?.death_save_due === true;
  const thinking = useEnemyTurnStore((s) => s.busy !== null && s.of === key);
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-border bg-surface-raised px-3 py-2 text-sm">
      <h2 className="font-display text-xl font-bold tracking-widest text-primary">COMBAT BOARD</h2>
      {round !== null && <Fact label="Round" value={round} />}
      <b className="text-neon-cyan" role="status">
        {round === null ? (encounter ? 'Initiative not rolled' : 'No fight') : active ? (active.kind === 'player' ? 'Your Turn' : `Turn of ${active.name}`) : 'Nobody can act'}
      </b>
      {round !== null && <Fact label="Action" value={actionLeft(encounter)} />}
      <span className="flex items-center gap-2">
        <Fact label="HP" value={status ? `${status.hp.current}/${status.hp.max}` : '—'} />
        {status && <HpBar hp={status.hp} className="w-16" />}
      </span>
      <Fact label="Head SP" value={status ? `${status.armor.head_sp.current}/${status.armor.head_sp.max}` : '—'} />
      <Fact label="Body SP" value={status ? `${status.armor.body_sp.current}/${status.armor.body_sp.max}` : '—'} />
      {status?.dead ? <b className="text-danger">DEAD</b> : wound && <b className={wound.cls}>{wound.label}</b>}
      {restState(status) && <span className="text-muted-foreground">{restState(status)!.label}</span>}
      {!encounter && status?.unconscious && !status.dead && <b className="text-warning">{status.stasis ? 'In stasis' : 'Unconscious'}</b>}
      {encounter?.trauma_team && <b className="text-neon-cyan">Trauma Team {encounter.trauma_team.rounds_left === null ? 'is here' : `in ${encounter.trauma_team.rounds_left} ${encounter.trauma_team.rounds_left === 1 ? 'Round' : 'Rounds'}`}</b>}
      {encounter?.corp_police && <b className="text-warning">Corporate police are here</b>}
      {conditions && <b className="text-warning">{conditions}</b>}
      {injuries > 0 && <b className="text-danger">{injuries} Critical {injuries === 1 ? 'Injury' : 'Injuries'}</b>}
      <span className="ml-auto flex items-center gap-2">
        {(own || status) && <DetailsButton campaignId={campaignId} encounter={own ? encounter : null} id={own?.id ?? ''} title={name} status={status} variant="outline" aria-label={`Details of ${name} (you)`}>You</DetailsButton>}
        {children}
        {encounter && key && <UndoTurn key={key} campaignId={campaignId} encounter={encounter} busy={thinking} />}
        {encounter && (
          <Button variant="outline" data-end-turn="true" className="border-primary text-neon-cyan" onClick={() => { void nextTurn(campaignId); }} disabled={round === null || blast || waiting || thinking || due}>End Turn</Button>
        )}
      </span>
      {active && <MovedField key={`${key}/${active.moved}`} campaignId={campaignId} active={active} />}
      {(encounter?.corp_police?.left.length ?? 0) > 0 && <p className="w-full text-xs text-warning">Corporate police the app could not add: {encounter!.corp_police!.left.join('; ')}</p>}
      {waiting && <p className="w-full text-xs text-warning" role="status">{ENEMY_TURN_ERRORS.OPEN}.</p>}
      {due && <p className="w-full text-xs text-warning" role="status">{DYING_ERRORS.DUE}.</p>}
      {blast && <p className="w-full text-xs text-warning" role="status">{FIRE_ERRORS.BLAST_WAITS}.</p>}
    </header>
  );
}

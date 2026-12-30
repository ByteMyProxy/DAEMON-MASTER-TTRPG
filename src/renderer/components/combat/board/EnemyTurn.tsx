import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { useCampaignCharacter } from '@/lib/campaignCharacter';
import { activeEnemy, attackParts, canBegin, isWaiting, reactionChoices, shotHeadline, shotNumbers, targetName, turnKey } from '@/lib/enemyTurn';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { useEnemyTurnStore } from '@/state/enemyTurnStore';
import { useRestoreRevisionStore } from '@/state/restoreRevisionStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { ENEMY_TURN_ERRORS } from '@shared/combat/enemyTurn';
import { GRAPPLE_ERRORS } from '@shared/combat/grapple';
import { INJURY_ERRORS } from '@shared/combat/injuredParts';
import { getRangeTables, getWeapons } from '@shared/data/GameDataLoader';
import type { CombatStatus, EncounterView } from '@shared/types/combat';
import { Panel } from './Panel';

/**
 * #788: lets the GM play the Turn of every enemy that comes up while the board is open. A Turn that was already going on when it was opened
 * waits for the button, and so do the one a restored snapshot is in and that of a Trauma Team medic (#542): none asks the GM anything. True while the panel below stands in place of "Your Action".
 */
export function useEnemyTurns(campaignId: string | undefined, encounter: EncounterView | null): boolean {
  const { byHand, begin, story, moveOn } = useEnemyTurnStore();
  const key = turnKey(encounter);
  const seen = useRef<{ fight: string; key: string; revision: number } | null>(null);
  const enemy = activeEnemy(encounter);
  const waits = encounter?.enemy_turn?.step;

  useEffect(() => {
    if (!campaignId || !encounter || encounter.campaign_id !== campaignId) return;
    moveOn(key);
    const before = seen.current;
    const { revision } = useRestoreRevisionStore.getState();
    seen.current = { fight: encounter.id, key, revision };
    if (before?.fight !== encounter.id || before.key === key || before.revision !== revision) return;
    if (enemy && enemy.trauma_team !== 'medic' && canBegin(encounter, enemy)) void begin(campaignId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per Turn
  }, [campaignId, encounter?.id, key]);

  useEffect(() => { if (campaignId && waits === 'story') void story(campaignId); }, [campaignId, waits, story]);

  if (isWaiting(encounter)) return true;
  return enemy !== undefined && byHand !== key && !encounter?.blast;
}

const Big = ({ children }: { children: ReactNode }) => <p className="font-display text-2xl font-semibold leading-snug text-accent-foreground">{children}</p>;

/** An enemy's Turn: what the GM has them do, what the one they go for does about it, and what came of it. */
export function EnemyTurn({ campaignId, encounter, status }: { campaignId: string; encounter: EncounterView; status: CombatStatus | null }) {
  const { of, busy: working, error: failed, begin, react, playByHand } = useEnemyTurnStore();
  const nextTurn = useCombatStore((s) => s.nextTurn);
  const own = useCampaignCharacter(campaignId);
  const defenses = useNetrunningStore((s) => s.defenses);
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog reads
  const catalog = useMemo(() => ({ weapons: getWeapons(), ranges: getRangeTables() }), [catalogVersion]);

  const key = turnKey(encounter);
  const [busy, error] = of === key ? [working, failed] : [null, null];
  const turn = encounter.enemy_turn;
  const enemy = encounter.combatants.find((c) => c.id === (turn?.by ?? encounter.active_combatant_id));
  const name = enemy?.name ?? 'Somebody';
  const asks = turn?.step === 'reaction';
  const target = turn && targetName(encounter, turn.intent.target);
  const stage = asks ? `ask/${turn.shot}` : turn ? 'done' : busy === 'thinking' ? 'thinking' : 'idle';
  const out = enemy?.dead ? 'They are dead.' : enemy?.unconscious && !enemy.death_save_due ? `${GRAPPLE_ERRORS.UNCONSCIOUS}: no Action.` : enemy?.no_action && !turn && !enemy.death_save_due ? `${INJURY_ERRORS.NO_ACTION}.` : enemy && !turn && !canBegin(encounter, enemy) ? `${ENEMY_TURN_ERRORS.USED}.` : '';

  // Who plays by keyboard goes on from the panel; somebody who is typing elsewhere keeps their place. The view comes before `busy` ends,
  // and a button that is still off takes no focus.
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const at = document.activeElement;
    if (at !== null && at !== document.body && !body.current?.contains(at) && !(at as HTMLElement).dataset.endTurn) return;
    (body.current?.querySelector<HTMLElement>('[data-first]') ?? body.current)?.focus();
  }, [stage, key, busy]);

  const byHand = (label: string) => <Button variant="outline" size="lg" className="h-12" disabled={busy === 'rolling'} onClick={() => void playByHand(campaignId)}>{label}</Button>;
  const goOn = (
    <Button size="lg" data-first data-action="continue" className="h-12 px-8 font-display text-lg font-bold" onClick={() => void nextTurn(campaignId)}>Continue</Button>
  );
  return (
    <Panel title={`Turn of ${name}`} aside={<span className="text-xs text-muted-foreground">the GM plays them</span>} className="min-h-0 flex-1 border-warning">
      <div ref={body} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none" data-stage={stage}>
        <div className="min-h-0 flex-1 space-y-4 p-4 @4xl:overflow-y-auto">
          {turn && <Big>{turn.intent.line}</Big>}

          {asks && turn.shots.map((s, i) => <p key={i} className="text-sm text-text-secondary">First attack: {shotHeadline(s, target!)}. {shotNumbers(s)}</p>)}
          {asks && (
            <>
              <div role="status">
                <p className="font-display text-xl font-bold text-warning">Aimed at {target}: what do {target === 'you' ? 'you' : 'they'} do?</p>
                <p className="text-sm text-text-secondary">{attackParts(encounter, turn, catalog).join(' · ')}</p>
              </div>
              <div className="grid gap-3 @3xl:grid-cols-3" role="group" aria-label="Reaction">
                {reactionChoices(encounter, turn, catalog, defenses, { status, own }).map((c, i) => (
                  <button
                    key={c.reaction} type="button" data-reaction={c.reaction} data-first={i === 0 || undefined} disabled={c.off !== '' || busy !== null}
                    onClick={() => void react(campaignId, c.reaction)}
                    className="flex min-h-32 flex-col items-start gap-1 border border-primary bg-surface-raised p-3 text-left hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:border-border disabled:bg-surface disabled:opacity-60"
                  >
                    <span className="font-display text-xl font-bold text-accent-foreground">{c.name}</span>
                    {c.chance && <span className="font-display text-3xl font-bold leading-none text-warning">{c.chance} <span className="text-sm font-normal text-text-secondary">to be hit</span></span>}
                    <span className="text-sm text-text-secondary">{c.off ? `${c.off}.` : `${c.note}.`}</span>
                  </button>
                ))}
              </div>
            </>
          )}

          {!turn && busy === 'thinking' && (
            <div role="status">
              <Big><span className="motion-safe:animate-pulse">The GM decides what {name} does…</span></Big>
              <p className="text-sm text-muted-foreground">This takes a few seconds. You do not have to wait: you can play this Turn by hand.</p>
            </div>
          )}
          {!turn && busy !== 'thinking' && <Big>{out || (enemy?.death_save_due && `${name} is dying: a Death Save comes first.`) || `It is the Turn of ${name}.`}</Big>}
          {!turn && !out && busy !== 'thinking' && enemy?.trauma_team === 'medic' && <p className="text-sm text-text-secondary">Play them by hand for first aid or the Cryopump (More actions), then leave with them.</p>}

          {turn && !asks && (
            <div className="space-y-3" role="status">
              {turn.shots.map((s, i) => (
                <div key={i}>
                  <p className="font-display text-4xl font-bold leading-none text-warning">{shotHeadline(s, target!)}</p>
                  <p className="mt-1 text-sm text-text-secondary">{turn.shots.length > 1 ? `Attack ${i + 1}: ` : ''}{shotNumbers(s)}</p>
                </div>
              ))}
              {turn.grab && <p className="font-display text-4xl font-bold leading-none text-warning">{turn.grab.won ? `${target === 'you' ? 'You are' : `${target} is`} held` : `${target === 'you' ? 'You get' : `${target} gets`} away`}</p>}
              {turn.step === 'story' && turn.message && <p className="text-sm text-muted-foreground">The GM tells it in the chat. You can go on.</p>}
            </div>
          )}
          {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-3 border-t border-border bg-surface-raised px-3 py-2">
          {asks ? byHand('Play it by hand instead')
            : turn ? <>{goOn}{turn.intent.act === 'other' && byHand('Give them an Action by hand')}</>
              : busy === 'thinking' ? byHand('Play it by hand')
                : out ? <>{goOn}{byHand('Your Action')}</>
                  : (
                    <>
                      <Button size="lg" data-first data-action="begin" className="h-12 px-8 font-display text-lg font-bold" onClick={() => void begin(campaignId)}>{error ? 'Try again' : 'Let the GM play it'}</Button>
                      {byHand('Play it by hand')}
                    </>
                  )}
        </div>
      </div>
    </Panel>
  );
}

/** Over "Your Action" while an enemy's Turn is played by hand: the way back. */
export function ByHandNotice({ campaignId, encounter }: { campaignId: string; encounter: EncounterView | null }) {
  const { of, error, byHand, begin } = useEnemyTurnStore();
  const enemy = activeEnemy(encounter);
  const key = turnKey(encounter);
  if (!encounter || !enemy || byHand !== key) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border border-warning/50 px-3 py-2 text-sm">
      <span role="status">You play the Turn of {enemy.name} by hand. End Turn when they are done.</span>
      {canBegin(encounter, enemy) && <Button variant="outline" size="sm" onClick={() => void begin(campaignId)}>Let the GM play it</Button>}
      {of === key && error && <p className="w-full text-danger" role="alert">{error}</p>}
    </div>
  );
}

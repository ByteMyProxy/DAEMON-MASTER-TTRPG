import { useMemo } from 'react';
import { ShortedLine } from '@/components/combat/ShortedLine';
import { speedwareText } from '@/components/combat/SpeedwareLine';
import { LuckSpinner } from '@/components/dice/LuckSpinner';
import { Button } from '@/components/ui/button';
import { CombatAwareness } from '@/components/character/CombatAwareness';
import { useGmControlled } from '@/components/character/GmControl';
import { useCampaignCharacter } from '@/lib/campaignCharacter';
import { useAwareness } from '@/lib/combatAwareness';
import { ambushLine } from '@/lib/ambush';
import { luckToSpend, useLuckPoints, useLuckPool } from '@/lib/luckPool';
import { rollInitiativeBlocker } from '@/pages/combatHelpers';
import { queueRows, useCombatStore } from '@/state/combatStore';
import { formatModifiers } from '@shared/dice/modifiers';
import type { EncounterView } from '@shared/types/combat';

/** What comes before the first Turn: Initiative, what an ambush asks for, and the cyberware that counts for it. Empty once there is nothing to say. */
export function FightSetup({ campaignId, name, encounter }: { campaignId: string; name: string; encounter: EncounterView | null }) {
  const { rollInitiative, addLogEntry } = useCombatStore.getState();
  const rows = useMemo(() => queueRows(encounter), [encounter]);
  const blocker = rollInitiativeBlocker(encounter !== null, rows);
  const player = rows.find((r) => r.kind === 'player');
  // #494: Luck goes into the player's own roll, so only while that row has not rolled
  const [luck, setLuck] = useLuckPoints(campaignId);
  const pool = useLuckPool(campaignId);
  const luckPool = player && player.initiative === null && blocker === null ? pool : null;
  const unrolled = encounter !== null && rows.some((r) => r.initiative === null && !r.defense);

  const own = useCampaignCharacter(campaignId);
  const awareness = useAwareness(own?.character).view; // #505
  const gmControlled = useGmControlled(campaignId);

  const ambush = encounter ? ambushLine(encounter) : '';
  const speedware = useCombatStore((s) => (s.statusFor === campaignId ? s.status?.speedware : null));

  const roll = async () => {
    await rollInitiative(campaignId, undefined, luckToSpend(luck, luckPool));
    setLuck(0);
    const rolled = useCombatStore.getState().encounter?.combatants.find((c) => c.kind === 'player');
    if (rolled && rolled.initiative !== null) {
      const terms = formatModifiers(rolled.initiative_roll?.applied_modifiers ?? []);
      addLogEntry(`Initiative: ${name.slice(0, 100)} rolled ${rolled.initiative}${terms ? ` (${terms})` : ''}`, campaignId, undefined, encounter?.id, '');
    }
  };

  return (
    <div className="shrink-0 space-y-2 px-3 pt-2 empty:hidden">
      {unrolled && (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" disabled={blocker !== null} onClick={() => { void roll(); }}>Roll Initiative</Button>
          <LuckSpinner pool={luckPool} points={luck} onChange={setLuck} />
          {blocker && <span className="text-xs text-warning" role="status">{blocker}</span>}
        </div>
      )}
      {own?.character && awareness && player?.initiative === null && (
        <details className="border border-border p-2 text-xs">
          <summary className="cursor-pointer">Combat Awareness: {awareness.spent} of {awareness.rank} points used. Split them anew before you roll?</summary>
          <div className="pt-2"><CombatAwareness key={own.campaignCharacterId} character={own.character} characterId={own.campaignCharacterId ?? undefined} campaignId={campaignId} disabled={gmControlled} /></div>
        </details>
      )}
      {ambush && <p className="border border-warning/50 p-2 text-sm" role="status">{ambush}</p>}
      <ShortedLine campaignId={campaignId} />
      {speedware && player?.initiative === null && <p className="text-xs text-muted-foreground">{speedwareText(speedware)}</p>}
    </div>
  );
}

// #542: calling Trauma Team, and leaving with them.
import { apiClient } from '@/lib/api';
import { callText, leaveProblem, type TraumaCallResult } from '@shared/combat/traumaCall';
import { livingEventText, type LivingEvent } from '@shared/rules/livingEvents';
import { surgeryIncluded } from '@shared/rules/traumaTeam';
import { characterChanged } from '@/lib/campaignCharacter';
import { traumaTier } from '@/lib/moreActions';
import { useNetrunningStore } from '@/state/netrunningStore';
import { ActionBar, ChanceLine, GoButton } from './ActionFrame';
import { firstOf, type MoreProps } from './MoreAction';

export function TraumaTeamAction({ campaignId, encounter, status, sheet, actor, card, out, gm, used, busy, run }: MoreProps) {
  const jackedIn = useNetrunningStore((s) => s.state?.active === true);
  const call = encounter.trauma_team;
  const tier = call?.tier ?? traumaTier(sheet.character);
  const client = encounter.combatants.find((c) => c.kind === 'player');
  const bill = tier && `${surgeryIncluded(tier) ? 'Every treatment is' : 'All treatment but Surgery is'} paid for; a night in a hospital bed is not.`;

  if (call?.rounds_left === null) {
    const problem = status && leaveProblem(call, { hp: status.hp, stabilized: status.stabilized, stasis: status.stasis !== null, held: client?.grapple?.role === 'defender', jackedIn });
    const leave = () => run(async () => {
      const { event } = await apiClient.post<{ event: LivingEvent | null }>('/api/game/trauma-team/leave', { campaign_id: campaignId });
      characterChanged(campaignId);
      return { text: event ? livingEventText(event) : 'Trauma Team left with the character.' };
    });
    return (
      <>
        <ActionBar>
          <ChanceLine odds={null} other={{ need: 'No Action', numbers: 'This ends the fight for the app' }} />
          <GoButton label="Leave with Trauma Team" why={firstOf(!status && 'The character is not loaded.', problem && `${problem}.`)} busy={busy} onClick={() => void leave()} />
        </ActionBar>
        <p className="text-xs text-muted-foreground">Their medics give first aid or use their Cryopump on their own Turns. {bill} Treat the injuries afterwards under Care and repairs, Hospital.</p>
      </>
    );
  }
  const go = () => run(async () => ({ text: callText(await apiClient.post<TraumaCallResult>('/api/game/trauma-team', { campaign_id: campaignId, combatant_id: actor.id })) }));
  return (
    <>
      <ActionBar>
        <ChanceLine odds={null} other={{ need: 'No check', numbers: 'A die says in how many Rounds they come' }} />
        <GoButton label="Call Trauma Team (Action)" why={firstOf(actor.kind === 'player' && gm, out, card?.problem && `${card.problem}.`, used)} busy={busy} onClick={() => void go()} />
      </ActionBar>
      <p className="text-xs text-muted-foreground">They come on top of the Initiative queue and get their client out. {bill}</p>
    </>
  );
}

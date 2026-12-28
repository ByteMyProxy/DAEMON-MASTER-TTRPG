import { apiClient } from '@/lib/api';
import { FACEDOWN_ERRORS, facedownText, type Facedown } from '@shared/combat/facedown';
import { ActionBar, ChanceLine, GoButton } from './ActionFrame';
import { firstOf, type MoreProps } from './MoreAction';

/** #626: the player's character faces an opponent down (Core PDF p.195). No Action; the server rolls for both and decides. */
export function FacedownAction({ campaignId, status, target, card, out, extras, busy, run }: MoreProps) {
  const off = card?.problem ?? (!target ? 'Nobody to face down' : target.kind === 'player' ? FACEDOWN_ERRORS.SELF
    : target.defense_spot !== null ? FACEDOWN_ERRORS.DEFENSE : target.unconscious ? FACEDOWN_ERRORS.UNCONSCIOUS
      : status?.facedown?.decided.includes(target.id) ? FACEDOWN_ERRORS.DECIDED : '');
  const go = () => target && run(async () => ({
    text: facedownText(await apiClient.post<Facedown>('/api/game/facedown', {
      campaign_id: campaignId, opponent_id: target.id, ...(extras.terms.length > 0 ? { modifiers: extras.terms } : {}),
    })),
  }));
  return (
    <>
      <ActionBar>
        <ChanceLine odds={null} other={{ need: 'Against their COOL + Reputation', numbers: 'COOL + Reputation + 1d10' }} />
        <GoButton label={`Face down ${target?.name ?? ''}`.trim()} why={firstOf(out, off && `${off}.`, extras.error)} busy={busy} onClick={() => void go()} />
      </ActionBar>
      <p className="text-xs text-muted-foreground">
        It takes no Action and no Luck. A tie changes nothing. Whoever loses backs down, or takes -2 on Actions against the other until they have defeated them once.
        A negative Reputation lowers the roll.
      </p>
    </>
  );
}

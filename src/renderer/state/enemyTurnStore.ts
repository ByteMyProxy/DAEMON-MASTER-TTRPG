import { create } from 'zustand';
import { apiClient } from '@/lib/api';
import { activeEnemy, canBegin, newEntries, turnKey } from '@/lib/enemyTurn';
import { deathSaveText } from '@/pages/combatHelpers';
import type { EnemyReaction, EnemyTurnView } from '@shared/combat/enemyTurn';
import type { ChatMessage } from '@shared/types/chat';
import type { DeathSaveResult, EncounterView } from '@shared/types/combat';
import { isOtherCampaign, onCampaignChange } from './activeCampaign';
import { useChatStore } from './chatStore';
import { useCombatStore } from './combatStore';
import { useSessionStore } from './sessionStore';

interface Answer { encounter: EncounterView | null; message?: ChatMessage }

interface EnemyTurnState {
  /** The Turn (`turnKey`) that `busy` and `error` are about; both mean nothing in any other. */
  of: string;
  busy: 'thinking' | 'rolling' | null;
  error: string | null;
  /** The Turn the player plays by hand. */
  byHand: string;
  /** The GM says what the active NPC does. */
  begin: (campaignId: string) => Promise<void>;
  react: (campaignId: string, reaction: EnemyReaction) => Promise<void>;
  /** The GM tells what came of it, in the chat. The fight never waits for it. */
  story: (campaignId: string) => Promise<void>;
  playByHand: (campaignId: string) => Promise<void>;
  /** This Turn is the one now: who was played by hand in an earlier one is not who acts any more. */
  moveOn: (key: string) => void;
  /** #789: the Turn was undone: it has not begun, and nobody plays it by hand yet. */
  startOver: () => void;
}

const IDLE = { of: '', busy: null, error: null, byHand: '' } as const;

/** #788: an enemy's Turn, step by step, over the routes of #787. The step itself is the server's (`EncounterView.enemy_turn`). */
export const useEnemyTurnStore = create<EnemyTurnState>((set, get) => {
  const board = () => useCombatStore.getState();
  /** The question the GM is thinking about; ended when the player takes the Turn over. */
  let asking: AbortController | null = null;
  /** The Turns this window has asked a story for: it is asked once, also when the panel is drawn again. */
  const told = new Set<string>();
  /** What Last result and the log have of a Turn: answers overtake each other, and each roll is shown once. */
  const logged = new Map<string, { id: string; shots: number; grab: boolean }>();
  /** Who was taken over by hand, and in which Turn. */
  let hand: { key: string; id: string } | null = null;

  const note = (turn: EnemyTurnView) => { logged.set(turn.id, { id: turn.id, shots: turn.shots.length, grab: turn.grab !== undefined }); };

  /** Each roll of the fight on screen that was not shown yet. */
  const showNew = async (campaignId: string, fight: string | undefined): Promise<void> => {
    const view = board().encounter;
    const turn = view?.enemy_turn;
    if (isOtherCampaign(campaignId) || !turn || view.id !== fight) return;
    const entries = newEntries(view, turn, logged.get(turn.id) ?? null);
    note(turn);
    for (const { text, shot } of entries) board().setLastResult(shot?.result ?? null, text, campaignId, view.id);
    if (entries.length > 0) await board().fetchStatus(campaignId);
  };

  /**
   * Sends one step and shows what came of it: the fight, the chat message, and each new roll in Last result and the log. A failure reads the
   * fight again, since the step may have happened all the same.
   */
  const step = async (campaignId: string, path: string, body: object, signal?: AbortSignal): Promise<string | null> => {
    const before = board().encounter;
    const turn = before?.enemy_turn;
    if (turn && !logged.has(turn.id)) note(turn); // what was there when the board was opened
    let error: string | null = null;
    try {
      const { encounter, message } = await apiClient.post<Answer>(`/api/game/encounter/${encodeURIComponent(campaignId)}/enemy-turn${path}`, body, signal);
      if (message) useChatStore.getState().receiveMessage(campaignId, message);
      const now = board().encounter;
      if (isOtherCampaign(campaignId) || now?.id !== before?.id) return null; // left, or another fight
      // An answer that was overtaken by the next Turn must not bring this one back
      if (encounter && now && encounter.id === now.id && encounter.turn_version >= now.turn_version) board().applyEncounter(encounter);
      else await board().fetchEncounter(campaignId);
    } catch (err) {
      if (signal?.aborted) return null;
      error = err instanceof Error ? err.message : 'Failed';
      if (!isOtherCampaign(campaignId)) await board().fetchEncounter(campaignId);
    }
    await showNew(campaignId, before?.id);
    return error;
  };

  const during = async (busy: 'thinking' | 'rolling', of: string, work: () => Promise<string | null>) => {
    set({ of, busy, error: null });
    const error = await work();
    if (get().of === of && get().busy === busy) set({ busy: null, error });
  };

  /** The Death Save an enemy's Turn begins with. */
  const save = async (campaignId: string, id: string, fight: string): Promise<string | null> => {
    let error: string | null = null;
    try {
      const made = await apiClient.post<DeathSaveResult>('/api/game/death-save', { campaign_id: campaignId, combatant_id: id });
      board().setLastResult(made, deathSaveText(made), campaignId, fight);
    } catch (err) {
      error = err instanceof Error ? err.message : 'Failed';
    }
    if (!isOtherCampaign(campaignId)) await board().fetchEncounter(campaignId);
    return error;
  };

  onCampaignChange(() => {
    asking = null;
    hand = null;
    set(IDLE);
  });

  return {
    ...IDLE,

    begin: async (campaignId) => {
      let view = board().encounter;
      const key = turnKey(view);
      if (!view || view.campaign_id !== campaignId || !key || (get().of === key && get().busy)) return;
      const dying = activeEnemy(view);
      if (dying?.death_save_due) { // #531: what is left of the Turn is played only when they live
        set({ byHand: '' });
        await during('rolling', key, () => save(campaignId, dying.id, view!.id));
        view = board().encounter;
        const enemy = activeEnemy(view);
        if (isOtherCampaign(campaignId) || !view || turnKey(view) !== key || !enemy || enemy.death_save_due || !canBegin(view, enemy)) return;
      }
      const question = asking = new AbortController();
      set({ byHand: '' });
      const session = useSessionStore.getState().currentSession;
      await during('thinking', key, () => step(campaignId, '', {
        expected_active_id: view.active_combatant_id, expected_version: view.turn_version,
        ...(session?.campaign_id === campaignId ? { session_id: session.id } : {}),
      }, question.signal));
      if (asking === question) asking = null;
    },

    react: async (campaignId, reaction) => {
      const view = board().encounter;
      const turn = view?.enemy_turn;
      if (view?.campaign_id !== campaignId || turn?.step !== 'reaction' || get().busy === 'rolling') return;
      await during('rolling', turnKey(view), () => step(campaignId, '/react', { id: turn.id, shot: turn.shot, reaction }));
    },

    story: async (campaignId) => {
      const turn = board().encounter?.enemy_turn;
      if (turn?.step !== 'story' || told.has(turn.id)) return;
      told.add(turn.id);
      await step(campaignId, '/story', { id: turn.id }); // a refusal changes nothing: the result stands without a story
    },

    playByHand: async (campaignId) => {
      const view = board().encounter;
      const key = turnKey(view);
      if (!view || !key || (get().of === key && get().busy === 'rolling')) return; // the dice are on their way
      const asked = asking;
      asking = null;
      asked?.abort();
      set({ of: key, busy: null, error: null, byHand: key });
      hand = { key, id: view.active_combatant_id ?? '' };
      board().setActor(hand.id);
      if (asked) { // the GM's answer can have come first
        await board().fetchEncounter(campaignId);
        await showNew(campaignId, view.id);
      }
      const turn = board().encounter?.enemy_turn;
      if (isOtherCampaign(campaignId) || turnKey(board().encounter) !== key || turn?.step !== 'reaction') return;
      const error = await step(campaignId, '/stop', { id: turn.id });
      if (get().of === key) set({ error });
    },

    moveOn: (key) => {
      if (!hand || hand.key === key) return;
      if (board().actorId === hand.id) board().setActor('');
      hand = null;
    },

    startOver: () => {
      asking = null;
      told.clear(); // a restored snapshot (#812) can have the same Turn open again
      logged.clear();
      set(IDLE);
      get().moveOn('');
    },
  };
});

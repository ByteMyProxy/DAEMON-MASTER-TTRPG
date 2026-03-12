import { parsePlayerRollFence } from './mechanicsDispatcher.js';
import type { ChatMessage, PlayerRollBlock } from '@shared/types/chat.js';

export interface RollHistoryEntry extends PlayerRollBlock {
  timestamp: string;
  messageId: string;
}

export function extractRollHistory(messages: ChatMessage[]): RollHistoryEntry[] {
  return messages
    .filter((m) => m.role === 'player' && m.content.includes('<!--PLAYER_ROLL'))
    .map((m) => {
      const block = parsePlayerRollFence(m.content);
      if (!block) return null;
      return { ...block, timestamp: m.created_at, messageId: m.id };
    })
    .filter((e): e is RollHistoryEntry => e !== null);
}

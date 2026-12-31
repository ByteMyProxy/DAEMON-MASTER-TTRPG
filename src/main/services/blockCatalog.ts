import type { BlockCatalog } from '../../shared/combat/statBlocks.js';
import type { GameDataService } from './GameDataService.js';

/** The rows a stat block is read with (#634). */
export function blockCatalog(gameData: GameDataService): BlockCatalog {
  const { weapons, armor, cyberware, skills } = gameData.getAll() as unknown as Pick<BlockCatalog, 'weapons' | 'armor' | 'cyberware' | 'skills'>;
  return { blocks: gameData.getNpcStatBlocks(), medical: gameData.getMedicalServices(), weapons, armor, cyberware, skills };
}

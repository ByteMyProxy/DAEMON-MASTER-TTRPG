import type { DatabaseService } from '../database/sqlite.js';
import type { InventoryService } from './InventoryService.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import {
  LIVING_ERRORS, housingRow, housingRows, lifestyleRow, lifestyleRows, moveHome, readLiving, withCorporation, withLifestyle,
  type HomeAct, type Living, type Resident,
} from '../../../shared/rules/living.js';
import { MAX_CHARACTER_DATA_LENGTH } from '../../../shared/schemas/character-library.js';
import { parseJsonObject } from '../../../shared/utils/rawObject.js';

/** The character's home and Lifestyle (#616): the only writer of `characters.data.living` after creation. */
export class LivingService {
  constructor(private readonly db: DatabaseService, private readonly inventoryService: InventoryService) {}

  /** Picks the Lifestyle tier that is paid from the next month on. Costs nothing now. */
  setLifestyle(characterId: string, name: string): Living {
    const rows = this.inventoryService.economy();
    if (lifestyleRows(rows).length === 0) throw new ConflictError(LIVING_ERRORS.NO_TABLE);
    const row = lifestyleRow(rows, name);
    if (!row) throw new ValidationError(LIVING_ERRORS.UNKNOWN);
    return this.change(characterId, (living) => withLifestyle(living, row));
  }

  /** #617: rents (the first month is paid now), buys or moves into a home. The money and the record change together. */
  moveHome(characterId: string, act: HomeAct, name: string): { living: Living; balance: number } {
    const rows = this.inventoryService.economy();
    if (housingRows(rows).length === 0) throw new ConflictError(LIVING_ERRORS.NO_HOMES);
    const row = housingRow(rows, name);
    if (!row) throw new ValidationError(LIVING_ERRORS.HOME_UNKNOWN);
    const living = this.change(characterId, (now, who) => {
      const moved = moveHome(now, act, row, who, rows);
      if (typeof moved === 'string') throw new ConflictError(moved);
      if (moved.cost > 0) this.inventoryService.adjustBalance(characterId, -moved.cost, act === 'buy' ? `Home bought: ${row.name}` : `Rent, first month: ${row.name}`, 'purchase');
      return moved.living;
    });
    return { living, balance: this.inventoryService.getBalance(characterId) };
  }

  /** #617: whether the Exec has a Corporation; leaving it ends the corporate home. */
  setCorporation(characterId: string, member: boolean): Living {
    return this.change(characterId, (living, who) => {
      if (who.role !== 'Exec') throw new ConflictError(LIVING_ERRORS.NOT_EXEC);
      return withCorporation(living, member);
    });
  }

  /** One transaction: `act` reads the stored record and gives the new one; what it throws leaves everything as it was. */
  private change(characterId: string, act: (living: Living | undefined, who: Resident) => Living): Living {
    const db = this.db.getDatabase();
    return db.transaction(() => {
      const row = db.prepare('SELECT data FROM characters WHERE id = ?').get(characterId) as { data: string } | undefined;
      const data = parseJsonObject(row?.data);
      if (!data) throw new NotFoundError('Character');
      const living = act(readLiving(data.living), data);
      const json = JSON.stringify({ ...data, living });
      if (json.length > MAX_CHARACTER_DATA_LENGTH) throw new ValidationError('Character data exceeds size limit');
      db.prepare('UPDATE characters SET data = ?, updated_at = ? WHERE id = ?').run(json, new Date().toISOString(), characterId);
      return living;
    })();
  }
}

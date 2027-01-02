import type { DatabaseService } from '../database/sqlite.js';
import type { InventoryService } from './InventoryService.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import {
  LIVING_ERRORS, housingRow, housingRows, lifestyleRow, lifestyleRows, moveHome, readLiving, withCorporation, withDebt, withLifestyle,
  type HomeAct, type Living, type Resident,
} from '../../../shared/rules/living.js';
import { CLOCK_ERRORS, dateOf, daysBegun, monthOf, nextMonth, readGameTime } from '../../../shared/rules/calendar.js';
import { BILL_TEXT, EVENT_NAME_MAX, LIVING_EVENTS_MAX, type BillKind, type LivingEvent } from '../../../shared/rules/livingEvents.js';
import { BILL_ERRORS, dueBills, firstStop, payLate, settleDays, undated, type Bill, type DeathSaveRoll } from '../../../shared/rules/settlement.js';
import { TIER_TEXT, changeCoverage, type TraumaTier } from '../../../shared/rules/traumaTeam.js';
import { MAX_CHARACTER_DATA_LENGTH } from '../../../shared/schemas/character-library.js';
import { hasRole } from '../../../shared/rules/roleRanks.js';
import { parseJsonObject } from '../../../shared/utils/rawObject.js';
import { capCodePoints } from '../../../shared/utils/displayText.js';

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
      if (!hasRole(who, 'Exec')) throw new ConflictError(LIVING_ERRORS.NOT_EXEC);
      return withCorporation(living, member);
    });
  }

  /** #541: Trauma Team coverage: the month under way is paid now, a change comes with the next one. The money and the record change together. */
  setCoverage(characterId: string, tier: TraumaTier | 'none'): { living: Living; balance: number } {
    const db = this.db.getDatabase();
    return db.transaction(() => {
      const clock = db.prepare('SELECT g.game_time FROM characters c JOIN campaigns g ON g.id = c.campaign_id WHERE c.id = ?').get(characterId) as { game_time: string | null } | undefined;
      const living = this.change(characterId, (now) => {
        const done = changeCoverage(now, tier, clock ? dateOf(readGameTime(clock.game_time)) : null, this.inventoryService.economy());
        if (typeof done === 'string') throw new ConflictError(done);
        if (done.eb > 0 && tier !== 'none') this.inventoryService.adjustBalance(characterId, -done.eb, `Trauma Team, first month: ${TIER_TEXT[tier]}`, 'purchase');
        return done.living;
      });
      return { living, balance: this.inventoryService.getBalance(characterId) };
    })();
  }

  /** #618: what a player whose money does not cover both bills wants paid first. */
  setPayFirst(characterId: string, first: BillKind): Living {
    return this.change(characterId, (living) => {
      const { pay_first: _was, ...rest } = living ?? {};
      return first === 'rent' ? { ...rest, pay_first: 'rent' } : rest;
    });
  }

  /** #618: pays the month under way late. */
  payLate(characterId: string, what: BillKind): { living: Living; balance: number } {
    const db = this.db.getDatabase();
    return db.transaction(() => {
      const row = db.prepare('SELECT g.game_time FROM characters c JOIN campaigns g ON g.id = c.campaign_id WHERE c.id = ?').get(characterId) as { game_time: string | null } | undefined;
      if (!row) throw new ConflictError(BILL_ERRORS.NO_CAMPAIGN);
      const living = this.change(characterId, (now) => {
        const done = payLate(now, what, dateOf(readGameTime(row.game_time)), this.inventoryService.economy(), new Date().toISOString());
        if (typeof done === 'string') throw new ConflictError(done);
        this.charge(characterId, done.bill, done.eb, dateOf(readGameTime(row.game_time)));
        return done.living;
      });
      return { living, balance: this.inventoryService.getBalance(characterId) };
    })();
  }

  /** #618: the days that begin between two moments: bills, evictions, Death Saves. Inside the caller's transaction. */
  passDays(characterId: string, from: string, to: string, save: ((rolls: number) => DeathSaveRoll | null) | undefined): { changed: boolean; events: LivingEvent[] } {
    const start = this.read(characterId);
    if (!start || daysBegun(from, to).length === 0) return { changed: false, events: [] };
    const { living, charges, events } = settleDays(start, from, to, this.inventoryService.getBalance(characterId), this.inventoryService.economy(), save, new Date().toISOString());
    for (const { bill, eb, date } of charges) this.charge(characterId, bill, eb, date);
    this.change(characterId, () => living);
    return { changed: true, events };
  }

  /** #622: a week of hustling: what it brought is paid and written down. Inside the caller's transaction. */
  hustled(characterId: string, date: string, roll: number, text: string, eb: number): LivingEvent {
    if (eb > 0) this.inventoryService.adjustBalance(characterId, eb, `Hustle: ${text}`, 'income');
    return this.note(characterId, { date, kind: 'hustle', name: text, eb, roll });
  }

  /** #623: something from the services list. The money and the note change together, inside the caller's transaction. */
  payService(characterId: string, date: string, text: string, eb: number): LivingEvent {
    this.inventoryService.adjustBalance(characterId, -eb, `Service: ${text}`, 'purchase');
    return this.note(characterId, { date, kind: 'service', name: text, eb });
  }

  /** #621: a sale to a Fixer or through one, for the GM and the sheet; the money is in the ledger already. Inside the caller's transaction. */
  sold(characterId: string, date: string, text: string, eb: number): LivingEvent {
    return this.note(characterId, { date, kind: 'sale', name: text, eb });
  }

  /** #542: out of a fight with Trauma Team. Inside the caller's transaction. */
  rescued(characterId: string, date: string, tier: string): LivingEvent {
    return this.note(characterId, { date, kind: 'rescued', name: tier });
  }

  /** #611: a street drug wore off. Inside the caller's transaction. */
  woreOff(characterId: string, date: string, text: string): LivingEvent {
    return this.note(characterId, { date, kind: 'drug', name: capCodePoints(text, EVENT_NAME_MAX) });
  }

  /** #122: gear for gear. Inside the caller's transaction. */
  bartered(characterId: string, date: string, text: string): LivingEvent {
    return this.note(characterId, { date, kind: 'barter', name: text });
  }

  /** #623: the hospital bill: what the money does not cover is due when the next month begins (Core PDF p.226). Inside the caller's transaction. */
  payHospital(characterId: string, date: string, text: string, eb: number): LivingEvent {
    const paid = Math.max(0, Math.min(eb, this.inventoryService.getBalance(characterId)));
    if (paid > 0) this.inventoryService.adjustBalance(characterId, -paid, `Hospital: ${text}`, 'purchase');
    if (eb > paid) this.change(characterId, (living) => withDebt(living, eb - paid, nextMonth(monthOf(date))));
    return this.note(characterId, { date, kind: 'hospital', name: text, eb: paid, ...(eb > paid ? { owed: eb - paid } : {}) });
  }

  private note(characterId: string, what: Omit<LivingEvent, 'at'>): LivingEvent {
    const event: LivingEvent = { ...what, at: new Date().toISOString() };
    this.change(characterId, (living) => ({ ...living, events: [...(living?.events ?? []), event].slice(-LIVING_EVENTS_MAX) }));
    return event;
  }

  /** #618: the first day in these hours the player has to do something about. */
  firstStop(characterId: string, from: string, to: string, saves = true): string | undefined {
    const living = this.read(characterId);
    return living && firstStop(living, from, to, this.inventoryService.getBalance(characterId), this.inventoryService.economy(), saves);
  }

  /** #618: the date is about to be corrected: what is paid stays paid. `owes` false: they are dead, so nothing is due. */
  redate(characterId: string, date: string, to: string, owes = true): void {
    const living = this.read(characterId);
    if (!living) return;
    if (owes && dueBills(living, monthOf(date), this.inventoryService.economy()).some((b) => b.eb !== null)) throw new ConflictError(CLOCK_ERRORS.UNPAID);
    this.change(characterId, () => undated(living, monthOf(to)));
  }

  private charge(characterId: string, bill: Bill, eb: number, date: string): void {
    this.inventoryService.adjustBalance(characterId, -eb, bill.what === 'hospital' ? 'Hospital bill that was put off' : `${BILL_TEXT[bill.what]} for ${monthOf(date)}: ${bill.name}`, 'purchase');
  }

  private read(characterId: string): Living | undefined {
    const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(characterId) as { data: string } | undefined;
    return readLiving(parseJsonObject(row?.data)?.living);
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

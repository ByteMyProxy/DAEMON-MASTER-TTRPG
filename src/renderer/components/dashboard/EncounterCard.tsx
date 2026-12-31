import { useMemo, useState } from 'react';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { catalogAvailability } from '@/components/catalog/catalogAvailability';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { usePlaceStore } from '@/state/placeStore';
import { useSessionStore } from '@/state/sessionStore';
import { useStreetEncounterStore } from '@/state/streetEncounterStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { rangeText } from '@shared/combat/encounters';
import { ENCOUNTER_ROLL_ERRORS, partOf, rollLine, secondLines, subjectLines, type BountyView } from '@shared/combat/encounterRoll';
import { getEncounters } from '@shared/data/GameDataLoader';
import { ENCOUNTER_TABLES, type EncounterTable } from '@shared/types/gamedata';
import { stripInvisible } from '@shared/utils/displayText';

const NAMES: Readonly<Record<EncounterTable, string>> = { daytime: 'Daytime', evening: 'Evening', midnight: 'Midnight' };

const bountyText = (b: BountyView): string => ('paid' in b ? `Bounty paid: ${b.paid.toLocaleString('en-US')} eb.`
  : 'at_most' in b ? `There is a bounty. The GM pays your share when you have earned it, at most ${b.at_most.toLocaleString('en-US')} eb.` : ENCOUNTER_ROLL_ERRORS.NO_PAY);

/** #638: a roll on the street encounter tables, and the encounter the character is in. Give it the campaign's id as its key. */
export function EncounterCard() {
  const { campaignId, view, unread, busy, note, load, act } = useStreetEncounterStore();
  const place = usePlaceStore((s) => s.view?.places.find((p) => p.name === s.view?.current));
  const session = useSessionStore((s) => (s.currentSession?.campaign_id === campaignId ? s.currentSession?.id : undefined));
  const fighting = useCombatStore((s) => s.encounter?.campaign_id === campaignId);
  const [status, version] = [useCatalogStore((s) => s.status), useCatalogStore((s) => s.snapshotVersion)];
  const rows = useMemo(() => getEncounters(), [version]); // eslint-disable-line react-hooks/exhaustive-deps -- the snapshot this version names
  const [time, setTime] = useState<EncounterTable | ''>('');
  const [whole, setWhole] = useState(false);
  const e = view?.encounter;
  const part = partOf(place?.threat_rating);
  const why = part === 'none' ? ENCOUNTER_ROLL_ERRORS.NOTHING_HERE : fighting ? ENCOUNTER_ROLL_ERRORS.IN_FIGHT : null;

  async function fight(id: string) {
    if (await act({ act: 'fight', id })) useWindowManagerStore.getState().openWindow('combat');
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Street encounter</CardTitle>
        <p className="text-xs text-text-muted mt-1">A roll on the table of the time of day (Core Rulebook, PDF p.418-426), for the place you are at. The GM reads the result and tells it.</p>
      </CardHeader>
      <CardContent className="space-y-3">
        {rows.length === 0 && <CatalogNotice availability={catalogAvailability(status, version, rows)} label="street encounters" />}
        {unread && (
          <p role="status" className="flex items-center gap-2 text-xs text-danger">
            The encounter could not be read.
            <Button size="sm" variant="outline" onClick={() => { if (campaignId) void load(campaignId); }}>Try again</Button>
          </p>
        )}
        {view && rows.length > 0 && (
          <form className="flex flex-wrap items-center gap-3" onSubmit={(ev) => { ev.preventDefault(); void act({ act: 'roll', ...(time ? { time } : {}), ...(whole ? { whole_table: true } : {}) }, session); }}>
            <select aria-label="Encounter table" className="border border-border bg-surface px-2 py-1 text-sm text-text" value={time} disabled={busy} onChange={(ev) => setTime(ev.target.value as EncounterTable | '')}>
              <option value="">Now: {NAMES[view.now]}</option>
              {ENCOUNTER_TABLES.map((t) => <option key={t} value={t}>{NAMES[t]}</option>)}
            </select>
            {part !== 'none' && part.to - part.from < 99 && (
              <label className="flex items-center gap-2 text-sm text-text">
                <input type="checkbox" checked={whole} disabled={busy} onChange={(ev) => setWhole(ev.target.checked)} />
                Whole table, not only {rangeText(part)}
              </label>
            )}
            <Button type="submit" size="sm" disabled={busy || why !== null}>Roll encounter</Button>
          </form>
        )}
        {view && rows.length > 0 && why && <p className="text-xs text-text-muted">{why}</p>}
        {note && note !== why && <p role="alert" className="text-xs text-danger">{note}</p>}
        {e && (
          <section aria-label="Current encounter" className="space-y-2 border border-border p-3 text-sm">
            <p className="font-mono text-xs text-text-muted">{NAMES[e.table]}, 1d100: {rollLine(e)}</p>
            <p className="font-semibold text-text break-words">{stripInvisible(e.title)}</p>
            {secondLines(e).map((line, i) => <p key={i} className="text-text break-words">{line}</p>)}
            {e.subject && <div className="border-l border-border pl-3">{subjectLines(e).map((line, i) => <p key={i} className="text-text break-words">{line}</p>)}</div>}
            {view.bounty && <p className="text-text">{bountyText(view.bounty)}</p>}
            {view.bounty && 'at_most' in view.bounty && (!e.on_board || e.fight_over) && (
              <p className="text-xs text-text-muted">A new roll or {e.fight_over ? '24 hours at once end' : 'an hour ends'} this encounter, and its bounty with it.</p>
            )}
            {view.people === null && !e.fight_over && <p className="text-xs text-warning">{ENCOUNTER_ROLL_ERRORS.CHANGED}</p>}
            {view.people && !e.fight_over && view.people.app_can_place.length > 0 && (
              <div><p className="text-xs text-text-muted">In a fight the app adds:</p><ul className="list-disc pl-5">{view.people.app_can_place.map((l, i) => <li key={i} className="break-words">{l}</li>)}</ul></div>
            )}
            {view.people && !e.fight_over && view.people.yours.length > 0 && (
              <div><p className="text-xs text-text-muted">The GM settles, and you add them yourself:</p><ul className="list-disc pl-5">{view.people.yours.map((l, i) => <li key={i} className="break-words">{l}</li>)}</ul></div>
            )}
            <div className="flex flex-wrap gap-2">
              {!e.on_board && (view.people?.app_can_place.length ?? 0) > 0 && <Button size="sm" disabled={busy} onClick={() => { void fight(e.id); }}>Start the fight</Button>}
              {e.on_board && <span className="text-xs text-text-muted">{e.fight_over ? 'The fight is over.' : `These people are on the board.${view.bounty ? '' : ' The encounter ends with the fight.'}`}</span>}
              {(!e.on_board || e.fight_over) && <Button size="sm" variant="outline" disabled={busy} onClick={() => { void act({ act: 'over', id: e.id }); }}>It is over</Button>}
            </div>
          </section>
        )}
      </CardContent>
    </Card>
  );
}

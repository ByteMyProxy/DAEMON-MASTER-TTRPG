import { useEffect, useMemo } from 'react';
import { Badge } from '@/components/ui/badge';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useCatalogStore } from '@/state/catalogStore';
import { useReputationStore } from '@/state/reputationStore';
import { useBalance, useInventoryRows, useInventoryVersion } from '@/lib/useInventoryRows';
import type { CyberpunkCharacter } from '@shared/types/character';
import type { ReputationEvent } from '@shared/types/reputation';
import { injuryTitle, lostParts } from '@shared/combat/injuredParts';
import { isSuffered } from '@shared/combat/injuries';
import { readStasis, stasisLine } from '@shared/combat/stasis';
import { DEATH_TEXT, deathOf } from '@shared/combat/dying';
import { deathSavePenalty } from '@shared/combat/rules';
import { inventoryBodyEffects } from '@shared/data/bodyEffects';
import { eventText } from '@shared/rules/reputation';
import { derivedVitals } from '@shared/rules/derived';
import { complianceCyberwareLookup } from '../create/compliance';
import { LifepathPanel } from './LifepathPanel';
import { useCampaignCharacter } from '@/lib/campaignCharacter';
import { streetDrugText } from '@shared/rules/streetDrugs';
import { drugEffectLines } from '@shared/rules/drugEffects';
import { useDrugEffects } from '@/lib/drugEffects';
import { GameDatePanel } from './GameDatePanel';
import { LivingPanel } from './LivingPanel';
import { TraumaTeamPanel } from './TraumaTeamPanel';
import { ServicesPanel } from './ServicesPanel';
import { SheetNotes } from './SheetNotes';
import { chipGear } from '@shared/data/chipGear';
import { WoundTracker } from './WoundTracker';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';

interface StatusTabProps {
  character: CyberpunkCharacter;
  characterId?: string;
  campaignId?: string;
  /** Re-reads the character after a sheet change; absent = the sheet areas are read-only here. */
  onSheetSaved?: () => void | Promise<void>;
}

const ID_TEXT = 'text-[10px] tracking-[0.14em] uppercase text-[#2a4a5a]';

export function StatusTab({ character, characterId, campaignId, onSheetSaved }: StatusTabProps) {
  const played = useCampaignCharacter(campaignId);
  const gameDate = played?.gameDate ?? null; // #618
  const death = deathOf(played?.character); // #531
  const stasis = readStasis(played?.character?.stasis); // #540
  const balance = useBalance(characterId);
  const openWindow = useWindowManagerStore((s) => s.openWindow);
  const injuries = character.critical_injuries;
  const suffered = injuries?.filter(isSuffered).length ?? 0;
  const gone = lostParts(injuries ?? []); // #533
  const wounds = character.wounds;
  const conditions = character.conditions;

  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  const { rows, status: rowsStatus } = useInventoryRows(characterId, useInventoryVersion());
  const bodyEffects = useMemo(
    () => inventoryBodyEffects(rows, complianceCyberwareLookup()),
    [rows, catalogVersion], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const drugs = useDrugEffects(played?.character); // #612
  const painless = useMemo(() => chipGear(rows, complianceCyberwareLookup()).painless, [rows, catalogVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  // The Death Save as Combat rolls it: BODY with its working implants. Until the inventory is read: the stored one.
  const rowsKnown = rowsStatus === 'ready' || rowsStatus === 'idle';
  const deathSave = (rowsKnown ? derivedVitals(character, bodyEffects).deathSave : null) ?? character.death_save ?? null;
  const penalty = deathSavePenalty(character.death_save_penalty, injuries ?? []);
  const fashionRows = rows.filter((r) => r.item_category === 'fashion');
  const activeCampaignId = useCampaignStore((s) => s.activeCampaign?.id);
  const reputation = useReputationStore((s) => s.status);
  const ebAmount = (characterId ? (balance ?? character.money ?? 0) : character.money ?? 0);

  return (
    <div className="space-y-2 pt-3">

      {/* Wound tracker (#487) */}
      <ScanPanel>
        <SectionLabel label="Wound State" />
        <div className="px-3 py-2">
          {character.hp ? <WoundTracker hp={character.hp} showHp painless={painless || drugs.painless !== undefined} /> : <p className={ID_TEXT}>No HP data</p>}
          {death && <p className="pt-1 text-sm font-semibold text-danger" role="status">Dead. {DEATH_TEXT[death]}</p>}
          {!death && stasis && <p className="pt-1 text-sm text-[#ffb627]" role="status">{stasisLine(stasis)}</p>}
          {!death && !stasis && played?.character?.unconscious && <p className="pt-1 text-sm text-[#ffb627]" role="status">Unconscious for a minute</p>}
          {!death && played?.streetDrugs.map((d) => <p key={d.name} className="pt-1 text-sm text-[#ffb627]" role="status">On {streetDrugText(d)}</p>)}
          {!death && drugEffectLines(drugs).map((line) => <p key={line} className="text-xs text-[#a8c4d4]">{line}</p>)}
        </div>
      </ScanPanel>

      {/* Critical Injuries */}
      <ScanPanel>
        <SectionLabel
          label="Critical Injuries"
          sub={suffered > 0 ? `${suffered} active` : undefined}
        />
        <div className="px-3 py-2 space-y-1.5">
          {!injuries || injuries.length === 0 ? (
            <p
              className="text-[10px] tracking-[0.14em] uppercase text-[#2a4a5a]"
              style={{ fontFamily: "'Rajdhani', sans-serif" }}
            >
              No critical injuries
            </p>
          ) : (
            injuries.map((injury, i) => (
              <div
                key={i}
                className="border-l-2 border-l-[#ffb627] border border-[#2a3a1a] bg-[#ffb627]/5 px-3 py-2 space-y-0.5"
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className="text-[11px] font-semibold text-[#a8c4d4]"
                    style={{ fontFamily: "'JetBrains Mono', monospace" }}
                  >
                    {injuryTitle(injury)}
                  </span>
                  <Badge variant="default">{injury.body_part}</Badge>
                  <Badge variant={injury.treated ? 'active' : 'gritty'}>
                    {injury.treated ? 'Treated' : 'Untreated'}
                  </Badge>
                </div>
                <p
                  className="text-[10px] text-[#5a7a8a]"
                  style={{ fontFamily: "'Rajdhani', sans-serif" }}
                >
                  {injury.effect}
                </p>
              </div>
            ))
          )}
          {gone.length > 0 && <p className="text-xs text-[#ffb627]">Missing until a Treatment replaces it: {gone.join(', ')}</p>}
        </div>
      </ScanPanel>

      {/* Wounds + Conditions */}
      <div className="grid grid-cols-2 gap-2">
        <ScanPanel>
          <SectionLabel label="Wounds" sub={wounds && wounds.length > 0 ? `${wounds.length}` : undefined} />
          <div className="px-3 py-2 space-y-0.5">
            {!wounds || wounds.length === 0 ? (
              <p
                className="text-[10px] tracking-[0.14em] uppercase text-[#2a4a5a]"
                style={{ fontFamily: "'Rajdhani', sans-serif" }}
              >
                None
              </p>
            ) : (
              wounds.map((wound, i) => (
                <div key={i} className="flex items-start gap-1.5 min-h-[18px]">
                  <span className="text-[#3a6a80] text-[10px] mt-px" style={{ fontFamily: "'JetBrains Mono', monospace" }}>›</span>
                  <span
                    className="text-[10px] text-[#a8c4d4]"
                    style={{ fontFamily: "'JetBrains Mono', monospace" }}
                  >
                    {wound}
                  </span>
                </div>
              ))
            )}
          </div>
        </ScanPanel>

        <ScanPanel>
          <SectionLabel label="Conditions" sub={conditions && conditions.length > 0 ? `${conditions.length}` : undefined} />
          <div className="px-3 py-2 space-y-0.5">
            {!conditions || conditions.length === 0 ? (
              <p
                className="text-[10px] tracking-[0.14em] uppercase text-[#2a4a5a]"
                style={{ fontFamily: "'Rajdhani', sans-serif" }}
              >
                None
              </p>
            ) : (
              conditions.map((condition: string, i: number) => (
                <div key={i} className="flex items-start gap-1.5 min-h-[18px]">
                  <span className="text-[#3a6a80] text-[10px] mt-px" style={{ fontFamily: "'JetBrains Mono', monospace" }}>›</span>
                  <span
                    className="text-[10px] text-[#a8c4d4]"
                    style={{ fontFamily: "'JetBrains Mono', monospace" }}
                  >
                    {condition}
                  </span>
                </div>
              ))
            )}
          </div>
        </ScanPanel>
      </div>

      {/* Death Save + EB + Lifepath */}
      <div className="grid grid-cols-3 gap-2">
        <ScanPanel>
          <SectionLabel label="Death Save" />
          <div className="px-3 py-2">
            <span
              className="text-2xl font-bold tabular-nums text-[#a8c4d4]"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              {deathSave ?? '—'}
            </span>
            <p className="text-[10px] text-[#5a8a9a]">
              {deathSave === null ? 'BODY unknown' : `Roll 1d10${penalty > 0 ? ` + ${penalty}` : ''} under ${deathSave}`}
            </p>
            <p className={`text-[10px] ${penalty > 0 ? 'text-[#ffb627]' : 'text-[#5a8a9a]'}`}>Death Save Penalty: {penalty}</p>
          </div>
        </ScanPanel>

        {(characterId || character.money !== undefined) && (
          <ScanPanel>
            <div className="flex items-baseline justify-between px-3 py-1.5 border-b border-[#00f0ff]/8">
              <span
                className="text-[10px] font-semibold tracking-[0.22em] uppercase text-[#00f0ff]"
                style={{ fontFamily: "'Rajdhani', sans-serif" }}
              >
                Eurodollars
              </span>
              {characterId && (
                <button
                  onClick={() => openWindow('adjustEB', { characterId })}
                  className="text-[8px] tracking-[0.12em] uppercase px-1.5 py-0.5 border border-[#ffb627]/40 text-[#ffb627] hover:bg-[#ffb627]/10 transition-colors"
                  style={{ fontFamily: "'Rajdhani', sans-serif" }}
                >
                  Adjust
                </button>
              )}
            </div>
            <div className="px-3 py-2">
              <span
                className="text-2xl font-bold tabular-nums text-[#ffb627]"
                style={{ fontFamily: "'JetBrains Mono', monospace" }}
              >
                {ebAmount.toLocaleString()}
                <span
                  className="text-sm ml-1 text-[#ffb627]/70"
                  style={{ fontFamily: "'Rajdhani', sans-serif" }}
                >
                  eb
                </span>
              </span>
            </div>
          </ScanPanel>
        )}
      </div>

      <LifepathPanel character={character} characterId={characterId} onSaved={onSheetSaved} />

      {campaignId && <GameDatePanel campaignId={campaignId} onChanged={onSheetSaved} />}
      <LivingPanel character={character} characterId={characterId} gameDate={gameDate} dead={death !== null} onSaved={onSheetSaved} />
      <TraumaTeamPanel character={character} characterId={characterId} onSaved={onSheetSaved} />
      {campaignId && characterId && <ServicesPanel campaignId={campaignId} characterId={characterId} onChanged={onSheetSaved} />}

      {/* Addictions, housing, Lifestyle, rent and the maximum-HP override (#487) */}
      <SheetNotes character={character} characterId={characterId} onSaved={onSheetSaved} />

      {/* Fashion: the inventory rows; the creation list only without an inventory character */}
      <ScanPanel>
        <SectionLabel label="Fashion" />
        <div className="px-3 py-2">
          {characterId ? (
            <FashionList
              empty={rowsStatus === 'loading' ? 'Loading' : rowsStatus === 'failed' ? 'Could not read the inventory' : 'None'}
              items={fashionRows.map((r) => ({ key: r.id, text: `${r.item_name}${r.quantity > 1 ? ` x${r.quantity}` : ''}${r.equipped === 1 ? ' (worn)' : ''}` }))}
            />
          ) : (
            <FashionList empty="None" items={(character.fashion ?? []).map((f, i) => ({ key: String(i), text: typeof f === 'string' ? f : f.name }))} />
          )}
        </div>
      </ScanPanel>

      {/* Reputation events: the store holds the active campaign only */}
      {campaignId && (
        <ScanPanel>
          <SectionLabel label="Reputation Events" />
          <div className="px-3 py-2">
            {campaignId !== activeCampaignId ? (
              <p className={ID_TEXT}>Activate this campaign to see its Reputation</p>
            ) : (
              <ReputationEvents events={reputation?.events} />
            )}
          </div>
        </ScanPanel>
      )}

    </div>
  );
}

function FashionList({ items, empty }: { items: { key: string; text: string }[]; empty: string }) {
  if (items.length === 0) return <p className={ID_TEXT}>{empty}</p>;
  return (
    <ul className="text-xs text-[#a8c4d4] space-y-0.5">
      {items.map((i) => <li key={i.key}>{i.text}</li>)}
    </ul>
  );
}

function ReputationEvents({ events }: { events: readonly ReputationEvent[] | undefined }) {
  if (!events) return <p className={ID_TEXT}>Reputation not loaded</p>;
  if (events.length === 0) return <p className={ID_TEXT}>None yet</p>;
  return (
    <ul className="text-xs text-[#a8c4d4] space-y-0.5 max-h-48 overflow-y-auto">
      {[...events].reverse().map((e, i) => (
        <li key={`${e.at}-${i}`}>
          <span className="tabular-nums text-[#5a8a9a]">{e.at.slice(0, 10)}</span>{' '}
          <span className="tabular-nums font-bold">{eventText(e)}</span>{' '}
          {e.faction ? `${e.faction}: ` : ''}{e.reason || 'Deed unknown'}
        </li>
      ))}
    </ul>
  );
}

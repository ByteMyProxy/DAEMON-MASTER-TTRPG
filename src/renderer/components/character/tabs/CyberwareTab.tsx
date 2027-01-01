import { CoatLine } from '@/components/combat/CoatLine';
import { looseVials } from '@/lib/vials';
import { CYBERWEAPON_ERRORS, coatedWith } from '@shared/data/cyberweapon';
import { SellDialog } from '../SellDialog';
import { NATURAL_SIDES, sideShort, sideSuffix } from '@shared/data/cyberwareMounts';
import { deckSide, isArmDeckOption, ownedDecks, pickDeckForArm } from '@shared/netrunning/deck';
import { programOfRow, toDeckRows } from './deckView';
import { useState, useEffect, useMemo } from 'react';
import { chipSkillOf } from '@shared/data/skillChip';
import { ChipSkillPicker } from '../ChipSkillPicker';
import { CyberweaponHolder } from '../CyberweaponHolder';
import { AttachmentLine } from './AttachmentLine';
import { attachmentsByWeapon } from '@shared/data/attachments';
import { WORN_ERRORS } from '@shared/data/wornHosts';
import { useInventoryStore } from '@/state/inventoryStore';
import { useCyberwareLookup } from '@/hooks/useCyberwareLookup';
import { useCatalogStore } from '@/state/catalogStore';
import { getProgramByName, getCyberware, getItemRepair } from '@shared/data/GameDataLoader';
import { makeHumanityLossLookup, type CyberpsychosisTier } from '@shared/rules/humanity';
import type { HlRollResult } from '@shared/types/humanity';
import type { TherapyOrder } from '@shared/rules/therapy';
import { TherapyControls } from './TherapyControls';
import { BodysculptControls } from './BodysculptControls';
import { useGmControlledSheet } from '../GmControl';
import { SurgeonPicker } from '../SurgeonPicker';
import { installNeed, SURGERY_HOURS, venueOf, type SurgeryOrder } from '@shared/rules/surgery';
import type { SculptOrder } from '@shared/rules/bodysculpt';
import {
  humanityPanelModel,
  pieceHlLabel,
  rowCatalogHl,
  hlRollView,
  installAnswerLine,
  sculptResultLine,
  therapyResultLine,
  TIER_LABEL,
  type HumanityPanelModel,
} from './humanityView';
import {
  DESTROYED_BADGE,
  SHIELDED_BADGE,
  SHORTED_BADGE,
  SHORT_OUT_TITLE,
  WORKS_AGAIN_TITLE,
  DESTROYED_INSTALL_TITLE,
  MEDICAL_GRADE_BADGE,
  MEDICAL_GRADE_BUTTON,
  NEEDS_CAMPAIGN,
  canReplaceWithMedicalGrade,
  destroyConfirmText,
  hostedOptionText,
  inactiveLabel,
  injuryHints,
  medicalGradeConfirmText,
  pooledDestroyedLabel,
  repairHintLine,
  requirementInstallTitle,
  sellLabel,
} from './cyberwareConditionView';
import { findCatalogByName } from '../create/compliance';
import { MEDICAL_GRADE_COST, isMedicalGradeRow } from '@shared/data/cyberwareCondition';
import { readRepairJob } from '@shared/data/itemRepair';
import type { RepairResult } from '@shared/types/combat';
import { apiClient } from '@/lib/api';
import { repairStartText } from '@/lib/repairText';
import { isUnpricedKey } from '@shared/data/unpricedKey';
import { useCombatStore } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { parseJsonObject } from '@shared/utils/rawObject';
import { LOOSE_ARM_ERRORS, changesWithAnAction, comesOffWhole, readLooseArm, wholeArm } from '@shared/data/quickChange';
import {
  isFitted,
  readCyberware,
  foundationInstances,
  installCandidates,
  locationSlotSummary,
  optionSlotCost,
  validateInstall,
  sidesFor,
  uninstallBlock,
  uninstallCascade,
  seededInstallColumns,
  type CyberwareRowInput,
  type CyberwareState,
  type FoundationInstance,
  type Side,
} from '@shared/data/cyberwareInstall';
import { inventoryBodyEffects, raisedStats } from '@shared/data/bodyEffects';
import type { CyberpunkCharacter } from '@shared/types/character';
import type { ValidTab } from '../CharacterSheet';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';

/* ── Local types ────────────────────────────────────────────────────────────── */

type InstallVenue = 'mall' | 'clinic' | 'hospital';

/** Display-only fields read from a row's item_data (install rules come from `readCyberware`). */
interface RowDisplay {
  type: string;
  /** Number for seeded items; dice string (e.g. "2d6") for market items */
  humanityCost: number | string;
  install?: InstallVenue;
}

/* ── Design constants ───────────────────────────────────────────────────────── */

// SCAN_LINES, ScanPanel, SectionLabel imported from @/components/ui/scan-panel

// Core p.937 cyberpsychosis tiers on effective EMP (labels and rules in humanityView / @shared/rules/humanity)
const TIER_COLOR: Readonly<Record<CyberpsychosisTier, string>> = {
  none:                      '#00f0ff',
  borderline_dissociative:   '#5ba4d8',
  borderline_cyberpsychosis: '#ffb627',
  cyberpsychosis:            '#f03a47',
  extreme:                   '#f03a47',
};

const VENUE_STYLE: Record<InstallVenue, string> = {
  mall:     'text-[#4a7a9a] border-[#4a7a9a]/50',
  clinic:   'text-[#ffb627] border-[#ffb627]/50',
  hospital: 'text-[#f03a47] border-[#f03a47]/50',
};

const RAJ = { fontFamily: "'Rajdhani', sans-serif" };
const MONO = { fontFamily: "'JetBrains Mono', monospace" };

/* ── Row display helpers ────────────────────────────────────────────────────── */

function readDisplay(name: string, itemData: string | null): RowDisplay {
  const p: { type?: unknown; humanity_cost?: unknown; humanity_loss?: unknown; install?: unknown } = parseJsonObject(itemData) ?? {};
  const install = p.install === 'mall' || p.install === 'clinic' || p.install === 'hospital' ? p.install : undefined;
  return {
    type: typeof p.type === 'string' && p.type !== '' ? p.type : 'Other',
    // Medical-grade: no Humanity Loss (Core p.893).
    humanityCost: isMedicalGradeRow(name, itemData) ? 0
      : typeof p.humanity_cost === 'number' ? p.humanity_cost
      : typeof p.humanity_loss === 'string' ? p.humanity_loss : '?',
    install,
  };
}

function displayOf(map: ReadonlyMap<string, RowDisplay>, id: string): RowDisplay {
  return map.get(id) ?? { type: 'Other', humanityCost: '?' };
}

function errorText(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Request failed';
}

/* ── Primitive components ───────────────────────────────────────────────────── */

// ScanPanel + SectionLabel imported from @/components/ui/scan-panel

function VenueBadge({ venue }: { venue: InstallVenue }) {
  return (
    <span
      className={`text-[8px] font-semibold tracking-[0.12em] uppercase border px-1 py-0.5 rounded-sm ${VENUE_STYLE[venue]}`}
      style={RAJ}
    >
      {venue}
    </span>
  );
}

function ConditionBadge({ label, danger }: { label: string; danger?: boolean }) {
  return (
    <span
      className={`text-[8px] font-semibold tracking-[0.12em] uppercase border px-1 py-0.5 rounded-sm ${
        danger ? 'text-[#f03a47] border-[#f03a47]/50' : 'text-[#5ba4d8] border-[#5ba4d8]/50'
      }`}
      style={RAJ}
    >
      {label}
    </span>
  );
}

/** Inline confirm for Mark destroyed / medical-grade replacement (#293). */
function ConditionConfirm({ text, busy, onConfirm, onCancel }: {
  text: string; busy: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <div className="flex items-center gap-2 px-2 py-1.5 rounded-sm border border-[#f03a47]/40 bg-[#f03a47]/5 mt-0.5">
      <span className="text-[10px] tracking-[0.08em] flex-1 text-[#f03a47]" style={RAJ}>{text}</span>
      <ActionButton label={busy ? 'Working…' : 'Confirm'} danger disabled={busy} onClick={onConfirm} />
      <ActionButton label="Cancel" disabled={busy} onClick={onCancel} />
    </div>
  );
}

function SlotBar({ used, total }: { used: number; total: number }) {
  const pct = total > 0 ? Math.min(used / total, 1) : 0;
  const color = pct >= 1 ? '#f03a47' : pct >= 0.75 ? '#ffb627' : '#00f0ff';
  return (
    <div className="flex items-center gap-1.5 flex-shrink-0">
      <div className="w-14 h-[3px] bg-[#1a2030] rounded-none overflow-hidden">
        <div
          className="h-full rounded-none transition-all duration-300"
          style={{ width: `${pct * 100}%`, backgroundColor: color, boxShadow: `0 0 4px ${color}60` }}
        />
      </div>
      <span className="text-[9px] tabular-nums" style={{ color, ...MONO }}>
        {used}/{total}
      </span>
    </div>
  );
}

function ActionButton({ label, onClick, disabled, title, danger }: {
  label: string; onClick: () => void; disabled?: boolean; title?: string; danger?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`text-[9px] font-semibold tracking-[0.1em] uppercase px-1.5 py-0.5 border rounded-sm transition-colors flex-shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${
        danger
          ? 'border-[#f03a47]/40 text-[#f03a47]/80 hover:bg-[#f03a47]/15'
          : 'border-[#2a5a6a] text-[#3a6a80] hover:text-[#00f0ff]/80 hover:border-[#00f0ff]/40'
      }`}
      style={RAJ}
    >
      {label}
    </button>
  );
}

/* ── Humanity Panel ─────────────────────────────────────────────────────────── */

function Stat({ label, value, color }: { label: string; value: React.ReactNode; color?: string }) {
  return (
    <div>
      <span className="text-[10px] tracking-[0.12em] uppercase text-[#5a8a9a] block" style={RAJ}>
        {label}
      </span>
      <span className="text-xs tabular-nums" style={{ color: color ?? '#a8c4d4', ...MONO }}>
        {value}
      </span>
    </div>
  );
}

function HumanityPanel({
  model,
  therapy,
}: {
  model: HumanityPanelModel;
  /** Therapy controls; absent when Humanity Loss actions are not available. */
  therapy?: React.ReactNode;
}) {
  const color = TIER_COLOR[model.tier];

  return (
    <ScanPanel>
      <SectionLabel label="Humanity Status" />
      <div className="px-3 py-2.5 space-y-2">
        <div className="flex items-center gap-3">
          <div className="flex-1 h-1.5 bg-[#0f1620] rounded-none overflow-hidden">
            <div
              className="h-full rounded-none transition-all duration-500"
              style={{
                width: `${model.barPct * 100}%`,
                backgroundColor: color,
                boxShadow: `0 0 8px ${color}60`,
              }}
            />
          </div>
          <span
            className="text-sm font-bold tabular-nums min-w-[2.5ch] text-right"
            style={{ color, ...MONO }}
          >
            {model.current}/{model.max}
          </span>
        </div>

        {model.aboveMax && (
          <p className="text-[10px] text-[#ffb627]" style={RAJ}>
            Humanity is above the maximum (set before Humanity Loss tracking).
          </p>
        )}

        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex gap-5 flex-wrap">
            <Stat label="Humanity lost" value={`-${model.lost}`} color="#f03a47" />
            <Stat label="HL from installed chrome" value={model.chromeHl} color="#f03a47" />
            <Stat label="EMP" value={`${model.effectiveEmp}/${model.baseEmp}`} />
            <Stat label="Therapy can restore up to" value={model.therapyCap} />
          </div>
          <span className="text-[9px] font-semibold tracking-[0.16em] uppercase" style={{ color, ...RAJ }}>
            {TIER_LABEL[model.tier]}
          </span>
        </div>

        {therapy}
      </div>
    </ScanPanel>
  );
}

/* ── Uninstall confirm ──────────────────────────────────────────────────────── */

/** #567, Core PDF p.365. */
const BREAKS_DECK_TEXT = 'The cyberdeck in the Cyberarm breaks for good; its programs and hardware go back to the inventory.';

function UninstallConfirm({
  name,
  side,
  cascaded,
  breaksDeck,
  onConfirm,
  onCancel,
}: {
  name: string;
  side: Side | null;
  cascaded: number;
  breaksDeck: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex items-center gap-2 px-2 py-1.5 rounded-sm border border-[#f03a47]/40 bg-[#f03a47]/5 mt-0.5">
      <span className="text-[10px] tracking-[0.08em] flex-1 text-[#f03a47]" style={RAJ}>
        Uninstall {name}{sideSuffix(side)}?
        {cascaded > 0 && ` This also uninstalls ${cascaded} ${cascaded === 1 ? 'option' : 'options'}.`}
        {breaksDeck && ` ${BREAKS_DECK_TEXT}`}
      </span>
      <ActionButton label="Confirm" danger onClick={onConfirm} />
      <ActionButton label="Cancel" onClick={onCancel} />
    </div>
  );
}

/* ── Item Row ───────────────────────────────────────────────────────────────── */

function ItemRow({
  state,
  display,
  isFoundation = false,
  isLast = false,
  slot,
  actions,
  confirm,
  hlTaken,
  parentDestroyed = false,
  destroyed = state.destroyed,
  destroyedNote = null,
}: {
  state: CyberwareState;
  display: RowDisplay;
  isFoundation?: boolean;
  isLast?: boolean;
  slot?: { used: number; total: number };
  actions?: React.ReactNode;
  confirm?: React.ReactNode;
  /** HL taken by an installed piece (#292); not-installed rows show the catalog expression. */
  hlTaken?: { hl: number; note: string | null };
  /** The parent instance is destroyed (#293): "inactive: foundation destroyed". */
  parentDestroyed?: boolean;
  /** DESTROYED badge; a pooled parent passes `inst.destroyed` (every owner destroyed). */
  destroyed?: boolean;
  /** "k of N destroyed" for a pooled parent. */
  destroyedNote?: string | null;
}) {
  const inactive = inactiveLabel(state, parentDestroyed);
  const hlDisplay = hlTaken
    ? `-${hlTaken.hl}HL${hlTaken.note ? ` (${hlTaken.note})` : ''}`
    : typeof display.humanityCost === 'number'
      ? `-${display.humanityCost}HL`
      : `-${display.humanityCost} HL`;

  return (
    <div className={inactive ? 'opacity-60' : undefined}>
      <div className="flex items-center gap-2 min-h-[22px]">
        {!isFoundation && (
          <span className="text-[#1e3045] text-xs select-none w-4 flex-shrink-0" style={MONO}>
            {isLast ? '└─' : '├─'}
          </span>
        )}

        <span
          className={`text-xs flex-1 truncate ${isFoundation ? 'text-[#a8c4d4]' : 'text-[#5a7a8a]'}`}
          style={MONO}
        >
          {state.name}
          {sideSuffix(state.side)}
        </span>

        <div className="flex items-center gap-1.5 flex-shrink-0">
          {inactive && (
            <span
              className="text-[8px] tracking-[0.1em] uppercase border border-[#ffb627]/40 text-[#ffb627]/80 px-1 py-0.5 rounded-sm"
              style={RAJ}
            >
              {inactive}
            </span>
          )}
          {destroyed && <ConditionBadge label={DESTROYED_BADGE} danger />}
          {state.shorted && !state.installed && <ConditionBadge label={SHORTED_BADGE} danger />}
          {isFoundation && state.shielded && <ConditionBadge label={SHIELDED_BADGE} />}
          {destroyedNote && <ConditionBadge label={destroyedNote} danger />}
          {state.medicalGrade && <ConditionBadge label={MEDICAL_GRADE_BADGE} />}
          {display.install && <VenueBadge venue={display.install} />}
          <span className="text-[9px] tabular-nums text-[#f03a47]" style={MONO}>
            {hlDisplay}
          </span>
          {slot && <SlotBar used={slot.used} total={slot.total} />}
          {actions}
        </div>
      </div>
      {confirm}
    </div>
  );
}

/* ── Body Slot Panel ────────────────────────────────────────────────────────── */

function BodySlotPanel({ states }: { states: readonly CyberwareState[] }) {
  return (
    <ScanPanel>
      {locationSlotSummary(states).map(({ location, used, limit }) => {
        const pct = used / limit;
        const color = pct >= 1 ? '#f03a47' : pct >= 0.75 ? '#ffb627' : '#00f0ff';
        return (
          <div key={location} className="flex items-center gap-3 px-3 py-2">
            <span className="text-[9px] tracking-[0.18em] uppercase text-[#3a5a6a] w-20 flex-shrink-0" style={RAJ}>
              {location}
            </span>
            <div className="flex-1 h-[3px] bg-[#0f1620] rounded-none overflow-hidden">
              <div
                className="h-full rounded-none transition-all"
                style={{
                  width: `${Math.min(pct, 1) * 100}%`,
                  backgroundColor: color,
                  boxShadow: `0 0 4px ${color}50`,
                }}
              />
            </div>
            <span className="text-[9px] tabular-nums" style={{ color, ...MONO }}>
              {used}/{limit}
            </span>
          </div>
        );
      })}
    </ScanPanel>
  );
}

/* ── Main Component ─────────────────────────────────────────────────────────── */

interface CyberwareTabProps {
  character: CyberpunkCharacter;
  characterId?: string;
  /** The campaign whose own character this is; without one nothing is destroyed or repaired (#495). */
  campaignId?: string;
  onNavigate?: (tab: ValidTab, category?: string, search?: string, foundation?: string) => void;
  /** Called after an install or therapy changed the character's Humanity (#292), so the page refetches it. */
  onCharacterChanged?: () => void;
  /** False on a campaign view without a campaign character row (legacy): HL install and therapy are hidden. */
  hlActionsEnabled?: boolean;
}

/** An open roll-or-average choice for one dice-HL install (#292). */
interface PendingChoice {
  id: string;
  side?: Side;
  /** #477: the chosen host foundation (picker installs). */
  host?: string;
  name: string;
  /** Who operates, when its price does not cover the installation (#558). */
  order?: SurgeryOrder;
  roll: Extract<HlRollResult, { needs_choice: true }>;
}

/** A top-level entry of a type section: a foundation instance or an installed item outside any instance. */
type Node =
  | { kind: 'instance'; key: string; type: string; inst: FoundationInstance; owner: CyberwareState; children: CyberwareState[] }
  | { kind: 'single'; key: string; type: string; state: CyberwareState };

/** Brings a panel into view when it opens. */
const showPanel = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: 'nearest' });

function titleCase(type: string): string {
  return type.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
}

export function CyberwareTab({ character, characterId, campaignId, onNavigate, onCharacterChanged, hlActionsEnabled = true }: CyberwareTabProps) {
  const {
    items, balance, fetchInventory, hlRoll, installCyberware, therapy, bodysculpt, uninstallCyberware,
    destroyCyberware, setShorted, replaceWithMedicalGrade, nameSkillChip, changeHolder,
  } = useInventoryStore();
  const lookup = useCyberwareLookup();
  const snapshotVersion = useCatalogStore((st) => st.snapshotVersion);
  // snapshotVersion is the cache key: getCyberware() reads the snapshot it identifies.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const hlLookup = useMemo(() => makeHumanityLossLookup(getCyberware()), [snapshotVersion]);
  const [choice, setChoice] = useState<PendingChoice | null>(null);
  /** An install that still needs its surgeon (#558). */
  const [surgery, setSurgery] = useState<Omit<PendingChoice, 'roll' | 'order'> | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selling, setSelling] = useState<{ id: string; name: string } | null>(null);
  const [activeFilter, setActiveFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [pickerKey, setPickerKey] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  /** Open Mark destroyed / medical-grade confirm (#293); `origin` keeps it in the panel where it was asked. */
  const [conditionConfirm, setConditionConfirm] = useState<
    { id: string; kind: 'destroy' | 'medical'; origin: 'row' | 'injury' } | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (characterId) void fetchInventory(characterId);
    // A choice, confirm or result line belongs to the character it was opened for.
    setChoice(null);
    setSurgery(null);
    setConditionConfirm(null);
    setNotice(null);
  }, [characterId, fetchInventory]);

  /**
   * Cyberware rows. With a characterId the inventory is the only source (install state in the
   * equipped/slot columns). Fallback for characters without DB inventory: the character.cyberware
   * blob, with install state derived the same way the server seeds it (read-only here).
   */
  const rows: CyberwareRowInput[] = useMemo(() => {
    if (characterId) {
      return items
        .filter((i) => i.item_category === 'cyberware')
        .map((i) => ({ ...i, slot: i.slot ?? null }));
    }
    return (character.cyberware ?? []).flatMap<CyberwareRowInput>((item, idx) => {
      if (typeof item === 'string') return [];
      return [{ id: `character-${idx}`, item_name: item.name, item_data: JSON.stringify(item), ...seededInstallColumns(item) }];
    });
  }, [characterId, items, character.cyberware]);

  // #609: with everything the character has, since some of it is in something they wear or under a glove
  const states = useMemo(() => readCyberware(characterId ? items.map((i) => ({ ...i, slot: i.slot ?? null })) : rows, lookup), [characterId, items, rows, lookup]);
  const wornPieces = states.filter((s) => s.wornIn !== undefined);
  // #487: a STAT minimum counts BODY with the implants already working, as the server does.
  const installStats = useMemo(
    () => character?.stats && raisedStats(character.stats, inventoryBodyEffects(rows, lookup)), [character?.stats, rows, lookup],
  );
  const installOptions = { stats: installStats, injuries: character.critical_injuries };
  const instances = useMemo(() => foundationInstances(states), [states]);
  /** #550: every Skill Chip that is owned, installed or not, with the Skill it was made for. */
  const skillChips = useMemo(() => {
    const data = new Map(rows.map((r) => [r.id, r.item_data]));
    return states.flatMap((s) => (s.rules.chip_level === undefined ? [] : [{ state: s, level: s.rules.chip_level, skill: chipSkillOf(data.get(s.id)) }]));
  }, [rows, states]);
  const vials = looseVials(items);
  // #600: a blade of its own takes a vial like any Light Melee Weapon; one that holds vials says so itself
  const blades = characterId ? states.filter((s) => {
    const weapon = s.rules.cyberweapon;
    if (s.rules.holds?.what === 'vial' || !weapon || !('melee_class' in weapon)) return false;
    return coatedWith(items.find((i) => i.id === s.id)?.item_data) !== null || (weapon.melee_class === 'light' && s.working && !s.medicalGrade && vials.length > 0);
  }) : [];
  const fittedOnWare = attachmentsByWeapon(items);
  const guns = characterId ? states.filter((s) => s.rules.takes !== undefined || fittedOnWare.has(s.id)) : []; // #872
  const holders = characterId ? states.filter((s) => s.rules.holds !== undefined) : []; // #552
  const stateById = useMemo(() => new Map(states.map((s) => [s.id, s])), [states]);
  const instanceByKey = useMemo(() => new Map(instances.map((i) => [i.key, i])), [instances]);
  // Inventory rows by id (with purchase_price) for the repair hint; empty for fallback rows.
  const itemById = useMemo(() => new Map(characterId ? items.map((i) => [i.id, i]) : []), [characterId, items]);
  const injuryPanel = useMemo(() => injuryHints(character.critical_injuries, states), [character.critical_injuries, states]);

  const displayById = useMemo(
    () => new Map(rows.map((r) => [r.id, readDisplay(r.item_name, r.item_data)])),
    [rows],
  );
  const display = (id: string): RowDisplay => displayOf(displayById, id);

  // Installed tree: one node per foundation instance, plus installed rows outside any instance
  // (standalone, natural-limb options, options whose parent is missing, invalid placements).
  const nodes: Node[] = useMemo(() => {
    const instKeys = new Set(instances.map((i) => i.key));
    const byId = new Map(states.map((s) => [s.id, s]));
    const result: Node[] = instances.map((inst) => {
      const owner = byId.get(inst.ownerIds[inst.ownerIds.length - 1]) as CyberwareState;
      return {
        kind: 'instance' as const,
        key: inst.key,
        type: displayOf(displayById, inst.ownerIds[0]).type,
        inst,
        owner,
        children: states.filter((s) => s.installed && s.parentKey === inst.key),
      };
    });
    for (const s of states) {
      if (!s.installed || s.instanceKey !== null) continue;
      if (s.parentKey !== null && instKeys.has(s.parentKey)) continue;
      result.push({ kind: 'single', key: s.id, type: displayOf(displayById, s.id).type, state: s });
    }
    return result;
  }, [states, instances, displayById]);

  const notInstalled = useMemo(() => states.filter((s) => !isFitted(s)), [states]);

  // Dynamic filter categories derived from the rows' types
  const filterCategories = useMemo(() => [
    { label: 'All', value: 'all' },
    ...Array.from(new Set([...displayById.values()].map((d) => d.type.toLowerCase())))
      .sort()
      .map((t) => ({ label: t.charAt(0).toUpperCase() + t.slice(1), value: t })),
  ], [displayById]);

  const query = searchQuery.trim().toLowerCase();
  const typeMatches = (type: string) => activeFilter === 'all' || type.toLowerCase() === activeFilter;
  const nameMatches = (name: string) => query === '' || name.toLowerCase().includes(query);
  // A foundation is shown when it or one of its options matches the search, so options never float orphaned.
  const visibleNodes = nodes.filter((n) => typeMatches(n.type) && (n.kind === 'instance'
    ? nameMatches(n.inst.name) || n.children.some((c) => nameMatches(c.name))
    : nameMatches(n.state.name)));
  const visibleNotInstalled = notInstalled.filter((s) => typeMatches(display(s.id).type) && nameMatches(s.name));

  const byType = new Map<string, Node[]>();
  for (const n of visibleNodes) {
    const list = byType.get(n.type) ?? [];
    list.push(n);
    byType.set(n.type, list);
  }
  const sortedTypes = [...byType.keys()].sort();

  // Base EMP (never mutated by cyberware); fallback 4 when the character has no EMP
  const baseEmp = character.stats?.EMP ?? 4;

  // Installed = equipped (in the body, even when not working); the HL taken per piece and the derived maximum
  // come from the shared rules (#292).
  const installedRows = useMemo(() => {
    const installedIds = new Set(states.filter((s) => s.installed).map((s) => s.id));
    return rows.filter((r) => installedIds.has(r.id)).map((r) => ({ id: r.id, item_name: r.item_name, item_data: r.item_data }));
  }, [rows, states]);
  const humanityModel = useMemo(
    () => humanityPanelModel({ humanity: character.humanity, baseEmp, installedRows, lookup: hlLookup }),
    [character.humanity, baseEmp, installedRows, hlLookup],
  );
  const hlTakenById = useMemo(
    () => new Map(installedRows.map((r) => [r.id, pieceHlLabel(r.item_data, rowCatalogHl(r, hlLookup))] as const)),
    [installedRows, hlLookup],
  );

  const canAct = !!characterId && !busy;
  const gmControlled = useGmControlledSheet(); // #557: the server refuses the player's own actions; therapy, sale and uninstall stay
  const canInstall = canAct && hlActionsEnabled && choice === null && surgery === null && !gmControlled;

  async function run(action: () => Promise<void>) {
    if (!characterId) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      await action();
      setPickerKey(null);
      setConfirmId(null);
      setConditionConfirm(null);
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  /** Install at the Humanity Loss the server holds (rolled, fixed or none), then show the result and refresh the character. */
  async function applyInstall({ id, side, host, name, order }: Omit<PendingChoice, 'roll'>) {
    const result = await installCyberware(characterId!, id, side, host, order);
    setChoice(null);
    setSurgery(null);
    setNotice(installAnswerLine(name, result));
    onCharacterChanged?.();
  }

  /** Install step 1 (#292): the server rolls Humanity Loss first; a fixed one, or one paid before (#546), installs directly. */
  const rollFor = (piece: Omit<PendingChoice, 'roll'>) => run(async () => {
    const roll = await hlRoll(characterId!, piece.id, piece.side, piece.host);
    if (!roll.needs_choice) {
      await applyInstall(piece);
      return;
    }
    setSurgery(null);
    setChoice({ ...piece, roll });
  });
  /** #558: used or found cyberware asks for a surgeon before anything else. */
  const install = (id: string, side?: Side, host?: string) => {
    const piece = { id, side, host, name: stateById.get(id)?.name ?? 'Cyberware' };
    if (installNeed(states, id, itemById.get(id)?.item_data, lookup) !== 'surgery') {
      void rollFor(piece);
      return;
    }
    setActionError(null);
    setNotice(null);
    setPickerKey(null);
    setSurgery(piece);
  };
  const takeRoll = () => {
    if (!choice) return;
    const { roll: _roll, ...piece } = choice;
    void run(() => applyInstall(piece));
  };
  const runTherapy = (order: TherapyOrder) => run(async () => {
    const result = await therapy(characterId!, order);
    setNotice(therapyResultLine(result));
    onCharacterChanged?.();
  });
  const runSculpt = async (order: SculptOrder) => {
    let done = false;
    await run(async () => {
      setNotice(sculptResultLine(await bodysculpt(characterId!, order)));
      done = true;
      onCharacterChanged?.();
    });
    return done;
  };
  // Uninstalling lifts the piece's maximum-Humanity reduction, so the character page needs a refresh too.
  const uninstall = (id: string) => run(async () => {
    await uninstallCyberware(characterId!, id);
    onCharacterChanged?.();
  });
  const sell = (id: string) => setSelling({ id, name: stateById.get(id)?.name ?? 'Cyberware' });

  /** The loose arm a piece is in, or is (#546). */
  const looseArm = (id: string) => (characterId && !stateById.get(id)?.installed ? readLooseArm(itemById.get(id)?.item_data) : null);
  /** A chip or an arm on a Quick Change Mount: an Action, not surgery (#546). */
  const isAction = (id: string): boolean => changesWithAnAction(states, id, itemById.get(id)?.item_data, lookup);
  const looseArmHasDeck = (id: string): boolean => items.some((i) => i.item_category === 'programs' && readLooseArm(i.item_data)?.arm === id);

  /** Whether taking this piece out also takes out a Cyberdeck option with a deck in it (#567). */
  function breaksDeck(id: string): boolean {
    const kept = new Set(comesOffWhole(states, id) ? wholeArm(states, id) : []);
    const out = new Set(uninstallCascade(states, id).filter((x) => !kept.has(x)));
    const sides = new Set(items.filter((i) => i.item_category === 'programs').map(deckSide));
    return states.some((s) => out.has(s.id) && isArmDeckOption(s.name) && s.side !== null && sides.has(s.side));
  }

  /** Uninstall straight away, or ask first when options would be uninstalled or a deck would break with it. */
  function requestUninstall(id: string) {
    if (!comesOffWhole(states, id) && uninstallCascade(states, id).length > 1 || breaksDeck(id)) setConfirmId(id);
    else void uninstall(id);
  }

  /** The deck a Cyberdeck option takes in, or why it cannot be installed (#567, Core PDF p.365); '' for other cyberware. */
  function armDeckText(name: string, part: 'deck' | 'error'): string {
    if (!isArmDeckOption(name)) return '';
    const deck = pickDeckForArm(ownedDecks(toDeckRows(items), programOfRow(getProgramByName), lookup));
    if ('error' in deck) return `: ${deck.error}`;
    return part === 'deck' ? `: takes in ${deck.row.item_name}` : '';
  }

  function uninstallControls(s: CyberwareState) {
    if (!characterId) return { actions: undefined, confirm: undefined };
    const cascaded = uninstallCascade(states, s.id).length - 1;
    const block = uninstallBlock(states, s.id); // #554
    return {
      actions: confirmId === s.id ? undefined : (
        <ActionButton
          label={comesOffWhole(states, s.id) ? 'Take off (Action)' : isAction(s.id) ? 'Take out (Action)' : 'Uninstall'} danger disabled={!canAct || block !== null}
          title={block ?? (comesOffWhole(states, s.id) ? 'The arm comes off with everything in it' : undefined)} onClick={() => requestUninstall(s.id)}
        />
      ),
      confirm: confirmId === s.id ? (
        <UninstallConfirm
          name={s.name}
          side={s.side}
          cascaded={cascaded}
          breaksDeck={breaksDeck(s.id)}
          onConfirm={() => void uninstall(s.id)}
          onCancel={() => setConfirmId(null)}
        />
      ) : undefined,
    };
  }

  /* ── Destroyed / repair / medical-grade (#293) ── */

  const nameOf = (id: string): string => {
    const s = stateById.get(id);
    return s ? `${s.name}${sideSuffix(s.side)}` : 'Cyberware';
  };
  const markDestroyed = (id: string) => run(async () => {
    const res = await destroyCyberware(characterId!, id);
    if (res.changed) setNotice(`${nameOf(id)} marked destroyed.`);
    onCharacterChanged?.();
  });
  // #555: the GM says which piece an EMP put out of order; it ends by itself or with "Works again"
  const shortOut = (id: string, on: boolean) => run(async () => {
    await setShorted(characterId!, id, on);
    setNotice(`${nameOf(id)} ${on ? 'is shorted out' : 'works again'}.`);
    await useCombatStore.getState().fetchStatus(campaignId!);
    onCharacterChanged?.();
  });
  function worksAgainButton(s: CyberwareState): React.ReactNode {
    return s.shorted && campaignId ? (
      <ActionButton label="Works again" disabled={!canAct} title={WORKS_AGAIN_TITLE} onClick={() => void shortOut(s.id, false)} />
    ) : null;
  }
  const repair = (id: string) => run(async () => {
    // #495: the character's own check; modifiers, Luck, a helper and the hours are in the Combat window's Repair tab.
    const res = await apiClient.post<RepairResult>('/api/game/repair', { campaign_id: campaignId!, inventory_id: id, skill: 'Cybertech' });
    setNotice(repairStartText(res));
    await Promise.all([fetchInventory(characterId!), useCombatStore.getState().fetchStatus(campaignId!)]);
    onCharacterChanged?.();
  });
  const replaceMedical = (id: string) => run(async () => {
    const name = nameOf(id);
    const res = await replaceWithMedicalGrade(characterId!, id);
    const n = res.uninstalled.length;
    setNotice(`${name} replaced with medical-grade for ${res.cost}eb; ${n} ${n === 1 ? 'option' : 'options'} back in the inventory.`);
    // Max Humanity is derived from the installed pieces: refresh the character like install/therapy do.
    onCharacterChanged?.();
  });

  /** Repair hint for a destroyed inventory row; null for fallback rows (no inventory row). */
  function repairText(id: string): string | null {
    const item = itemById.get(id);
    if (!item) return null;
    if (!campaignId) return `Repair: ${NEEDS_CAMPAIGN.toLowerCase()}`;
    return repairHintLine(item, isUnpricedKey(item.item_key) ? undefined : findCatalogByName(getCyberware(), item.item_name), getItemRepair());
  }

  function repairButton(id: string, blocked: boolean): React.ReactNode {
    const working = readRepairJob(parseJsonObject(itemById.get(id)?.item_data)) !== null;
    return (
      <ActionButton
        label={working ? 'Being repaired' : 'Repair'} disabled={!canAct || !campaignId || gmControlled || blocked || working}
        title={repairText(id) ?? undefined} onClick={() => void repair(id)}
      />
    );
  }

  function conditionConfirmFor(s: CyberwareState, origin: 'row' | 'injury'): React.ReactNode {
    if (!conditionConfirm || conditionConfirm.id !== s.id || conditionConfirm.origin !== origin) return undefined;
    const text = conditionConfirm.kind === 'destroy'
      ? destroyConfirmText(s.name, s.side)
      : `${medicalGradeConfirmText(s.name, s.side, uninstallCascade(states, s.id).length - 1)}${breaksDeck(s.id) ? ` ${BREAKS_DECK_TEXT}` : ''}`;
    return (
      <ConditionConfirm
        text={text}
        busy={busy}
        onConfirm={() => void (conditionConfirm.kind === 'destroy' ? markDestroyed(s.id) : replaceMedical(s.id))}
        onCancel={() => setConditionConfirm(null)}
      />
    );
  }

  /**
   * Mark destroyed (installed, intact), Repair (destroyed, any install state) and medical-grade replacement
   * (installed destroyed Cybereye/Cyberarm/Cyberleg). Only with a characterId: fallback rows have non-UUID ids.
   */
  function conditionControls(s: CyberwareState): { actions: React.ReactNode; confirm: React.ReactNode } {
    if (!characterId) return { actions: undefined, confirm: undefined };
    const asking = conditionConfirm !== null;
    const hint = s.destroyed ? repairText(s.id) : null;
    const lowFunds = balance === null || balance < MEDICAL_GRADE_COST;
    return {
      actions: (
        <>
          {s.installed && !s.destroyed && (
            <ActionButton
              label="Mark destroyed"
              danger
              disabled={!canAct || !campaignId || asking}
              title={campaignId ? undefined : NEEDS_CAMPAIGN}
              onClick={() => setConditionConfirm({ id: s.id, kind: 'destroy', origin: 'row' })}
            />
          )}
          {s.installed && !s.destroyed && !s.shorted && !s.shielded && !s.medicalGrade && s.inactiveReason !== 'invalid_placement' && campaignId && (
            <ActionButton label="Short out (EMP)" danger disabled={!canAct || asking} title={SHORT_OUT_TITLE} onClick={() => void shortOut(s.id, true)} />
          )}
          {worksAgainButton(s)}
          {s.destroyed && repairButton(s.id, asking)}
          {canReplaceWithMedicalGrade(s) && (
            <ActionButton
              label={MEDICAL_GRADE_BUTTON}
              disabled={!canAct || asking || lowFunds}
              title={lowFunds ? 'Insufficient funds' : undefined}
              onClick={() => setConditionConfirm({ id: s.id, kind: 'medical', origin: 'row' })}
            />
          )}
        </>
      ),
      confirm: (
        <>
          {hint && <p className="text-[9px] text-[#3a6a80] pl-1" style={RAJ}>{hint}</p>}
          {conditionConfirmFor(s, 'row')}
        </>
      ),
    };
  }

  /** Uninstall plus condition controls of one installed row. */
  function installedControls(s: CyberwareState): { actions: React.ReactNode; confirm: React.ReactNode } {
    const ctl = uninstallControls(s);
    const cond = conditionControls(s);
    return {
      actions: <>{cond.actions}{ctl.actions}</>,
      confirm: <>{ctl.confirm}{cond.confirm}</>,
    };
  }

  const therapyControls = characterId && hlActionsEnabled ? (
    <>
    <TherapyControls
      key={characterId}
      addictions={character.addictions ?? []} balance={balance} current={humanityModel.current} max={humanityModel.max}
      inCampaign={campaignId !== undefined} disabled={!canAct} onTherapy={runTherapy}
    />
    <BodysculptControls
      key={`sculpt-${characterId}`} balance={balance} inCampaign={campaignId !== undefined} disabled={!canAct || gmControlled} onSculpt={runSculpt}
    />
    </>
  ) : undefined;

  const messages = (
    <>
      {actionError && (
        <p className="text-xs text-danger px-1" role="alert">{actionError}</p>
      )}
      {notice && (
        <p className="text-xs text-[#8ab4c4] px-1" role="status" style={MONO}>{notice}</p>
      )}
    </>
  );

  /* Empty state: no augmentations at all. Humanity can be lost without cyberware, so its panel stays (#557). */
  if (rows.length === 0) {
    return (
      <div className="space-y-2 pt-3">
        {therapyControls && <HumanityPanel model={humanityModel} therapy={therapyControls} />}
        {messages}
        <div className="pt-5 flex flex-col items-center gap-3">
          <span className="text-[11px] tracking-[0.22em] uppercase text-[#1e3045]" style={RAJ}>
            No augmentations on record
          </span>
          {onNavigate && (
            <button
              onClick={() => onNavigate('market', 'cyberware')}
              className="text-[10px] tracking-[0.14em] uppercase border border-[#00f0ff]/25 text-[#00f0ff]/50 hover:text-[#00f0ff]/80 hover:border-[#00f0ff]/40 px-4 py-1.5 rounded-sm transition-all"
              style={RAJ}
            >
              + Browse Augmentations
            </button>
          )}
        </div>
      </div>
    );
  }

  function renderInstance(n: Extract<Node, { kind: 'instance' }>) {
    const { inst, owner, children } = n;
    const pickerOpen = pickerKey === inst.key;
    const owned = installCandidates(states, { parentName: inst.name, side: inst.side }).filter((c) => !looseArm(c.id));
    // #554: a full foundation still takes a piece that needs no slot (a Sensor Array)
    const open = inst.free > 0 || (!inst.medicalGrade && owned.some((c) => optionSlotCost(c.rules) === 0));
    const candidates = pickerOpen ? owned : [];
    const typeLabel = titleCase(n.type).toUpperCase();
    const ownerCount = inst.ownerIds.length;
    const pooledOwners = ownerCount > 1
      ? inst.ownerIds.map((id) => stateById.get(id)).filter((s): s is CyberwareState => s !== undefined)
      : [];
    // Pooled parent: one header (DESTROYED only when every owner is), then one Mark/Repair line per owner.
    const ctl = ownerCount > 1 ? uninstallControls(owner) : installedControls(owner);
    const headerState = ownerCount > 1
      ? { ...owner, name: `${inst.name} ×${ownerCount}`, ...(pooledOwners.some((o) => o.working) ? { working: true } : {}) }
      : owner;
    const destroyedCount = pooledOwners.filter((o) => o.destroyed).length;
    return (
      <div key={inst.key}>
        <ItemRow
          state={headerState}
          display={display(owner.id)}
          hlTaken={ownerCount > 1 ? undefined : hlTakenById.get(owner.id)}
          isFoundation
          slot={{ used: inst.used, total: inst.capacity }}
          actions={ctl.actions}
          confirm={ctl.confirm}
          destroyed={ownerCount > 1 ? inst.destroyed : owner.destroyed}
          destroyedNote={ownerCount > 1 ? pooledDestroyedLabel(destroyedCount, ownerCount) : null}
        />
        {characterId && pooledOwners.map((o, oi) => {
          const cond = conditionControls(o);
          return (
            <div key={o.id} className="pl-6">
              <div className="flex items-center gap-2 min-h-[20px]">
                <span className="text-[10px] flex-1 text-[#5a7a8a]" style={MONO}>
                  {inst.pooled ? 'Socket' : inst.name} {oi + 1}
                </span>
                {o.destroyed && <ConditionBadge label={DESTROYED_BADGE} danger />}
                {o.shorted && <ConditionBadge label={SHORTED_BADGE} danger />}
                {cond.actions}
              </div>
              {cond.confirm}
            </div>
          );
        })}
        {(children.length > 0 || open) && (
          <div className="pl-1 mt-0.5 space-y-0.5">
            {children.map((child, ci) => {
              const childCtl = installedControls(child);
              const parent = child.parentKey !== null ? instanceByKey.get(child.parentKey) : undefined;
              return (
                <ItemRow
                  key={child.id}
                  state={child}
                  display={display(child.id)}
                  hlTaken={hlTakenById.get(child.id)}
                  isLast={ci === children.length - 1 && !open}
                  actions={childCtl.actions}
                  confirm={childCtl.confirm}
                  parentDestroyed={parent?.destroyed === true}
                />
              );
            })}
            {open && characterId && hlActionsEnabled && !inst.destroyed && (
              <div className="flex items-center gap-2 min-h-[22px]">
                <span className="text-[#1e3045] text-xs select-none w-4 flex-shrink-0" style={MONO}>└─</span>
                <button
                  onClick={() => setPickerKey(pickerOpen ? null : inst.key)}
                  disabled={busy}
                  className="flex items-center gap-1 text-[10px] tracking-[0.1em] uppercase text-[#3a6a80] hover:text-[#00f0ff]/80 border border-dashed border-[#2a5a6a] hover:border-[#00f0ff]/40 rounded-sm px-2 py-0.5 transition-all"
                  style={RAJ}
                >
                  <span className="text-[8px]">+</span>
                  Install {typeLabel} option ({inst.free} free)
                </button>
                {onNavigate && (
                  <button
                    onClick={() => onNavigate('market', 'cyberware', undefined, inst.name)}
                    className="text-[10px] tracking-[0.1em] uppercase text-[#3a6a80] hover:text-[#00f0ff]/80 underline-offset-2 hover:underline"
                    style={RAJ}
                  >
                    Buy more
                  </button>
                )}
              </div>
            )}
            {pickerOpen && (
              <div className="ml-6 px-2 py-1.5 border border-[#00f0ff]/15 bg-[#00f0ff]/5 rounded-sm space-y-1">
                {candidates.length === 0 ? (
                  <p className="text-[10px] text-[#3a6a80]" style={RAJ}>No compatible option in inventory</p>
                ) : candidates.map((c) => {
                  const side = c.needsSide && inst.side ? inst.side : undefined;
                  const check = validateInstall(states, c.id, side, { ...installOptions, host: inst.name });
                  const reqTitle = check.ok ? null : requirementInstallTitle(check.reason);
                  return (
                  <div key={c.id} className="flex items-center gap-2">
                    <span className="text-[10px] flex-1 text-[#8ab4c4]" style={MONO}>{c.name}{armDeckText(c.name, 'deck')}</span>
                    <ActionButton
                      label={isAction(c.id) ? 'Put in (Action)' : 'Install'}
                      disabled={!canInstall || reqTitle !== null || armDeckText(c.name, 'error') !== ''}
                      title={reqTitle ?? undefined}
                      onClick={() => install(c.id, side, inst.name)}
                    />
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  /** A Cyberarm that is off, with a Quick Change Mount in it (#546): it goes back whole, or is taken apart. */
  function renderLooseArm(s: CyberwareState, side: Side) {
    const check = validateInstall(states, s.id, side, installOptions);
    const taken = !check.ok && check.reason === 'side_taken';
    const reqTitle = check.ok ? null : requirementInstallTitle(check.reason);
    return (
      <ItemRow
        key={s.id}
        state={s}
        display={display(s.id)}
        isFoundation
        actions={confirmId === s.id ? undefined : (
          <>
            {hlActionsEnabled && (
              <ActionButton
                label={`Put on ${sideShort(side)} (Action)`} disabled={!canInstall || taken || reqTitle !== null || s.destroyed}
                title={s.destroyed ? DESTROYED_INSTALL_TITLE : taken ? 'That side is already taken' : reqTitle ?? undefined}
                onClick={() => install(s.id, side)}
              />
            )}
            {worksAgainButton(s)}
            {s.destroyed && repairButton(s.id, false)}
            <ActionButton label="Take apart" danger disabled={!canAct} onClick={() => setConfirmId(s.id)} />
            <ActionButton
              label={sellLabel(s.destroyed)} disabled={!canAct || looseArmHasDeck(s.id)}
              title={looseArmHasDeck(s.id) ? LOOSE_ARM_ERRORS.HOLDS_DECK : 'Sells the arm alone; its pieces stay'} onClick={() => sell(s.id)}
            />
          </>
        )}
        confirm={confirmId === s.id ? (
          <div className="flex items-center gap-2 pl-1">
            <span className="text-[10px] flex-1 text-[#ffb627]" style={RAJ}>
              Take this arm apart? Its pieces are cyberware to install again, at a new Humanity Loss.{looseArmHasDeck(s.id) ? ` ${BREAKS_DECK_TEXT}` : ''}
            </span>
            <ActionButton label="Confirm" danger disabled={!canAct} onClick={() => void uninstall(s.id)} />
            <ActionButton label="Cancel" disabled={busy} onClick={() => setConfirmId(null)} />
          </div>
        ) : undefined}
      />
    );
  }

  function renderNotInstalled(s: CyberwareState) {
    const loose = looseArm(s.id);
    if (loose?.arm === s.id) return renderLooseArm(s, loose.side);
    if (loose) {
      const where = <span className="text-[9px] text-[#3a6a80]" style={RAJ}>In the Cyberarm that is off{sideSuffix(loose.side)}</span>;
      return <ItemRow key={s.id} state={s} display={display(s.id)} isFoundation actions={<>{where}{worksAgainButton(s)}{s.destroyed && repairButton(s.id, false)}</>} />;
    }
    let actions: React.ReactNode = null;
    if (characterId) {
      // #477: placement comes from the derived rules. A hosted option (no natural limb) installs from its foundation's
      // picker; a natural-limb option keeps L/R (it lands in the cyberlimb on that side when there is one).
      const r = s.rules;
      const hostedOption = r.foundational !== true && r.natural_limb === undefined
        && (r.hosts !== undefined || r.requires_unreadable === true);
      const opts = installOptions;
      const installButtons: React.ReactNode[] = [];
      if (!hlActionsEnabled) {
        // Legacy campaign without a campaign character row: Humanity Loss cannot be tracked (plan F9).
      } else if (hostedOption) {
        installButtons.push(
          <span key="from" className="text-[9px] text-[#3a6a80]" style={RAJ}>
            {s.destroyed ? 'Repair before installing' : hostedOptionText(r)}
          </span>,
        );
      } else if (s.needsSide) {
        for (const side of r.foundational ? sidesFor(states, s.name) : NATURAL_SIDES) {
          const check = validateInstall(states, s.id, side, opts);
          const taken = !check.ok && check.reason === 'side_taken';
          const reqTitle = check.ok ? null : requirementInstallTitle(check.reason);
          installButtons.push(
            <ActionButton
              key={side}
              label={`Install ${sideShort(side)}`}
              disabled={!canInstall || taken || reqTitle !== null || s.destroyed}
              title={s.destroyed ? DESTROYED_INSTALL_TITLE : taken ? 'That side is already taken' : reqTitle ?? undefined}
              onClick={() => install(s.id, side)}
            />,
          );
        }
      } else {
        const check = validateInstall(states, s.id, undefined, opts);
        const reqTitle = check.ok ? null : requirementInstallTitle(check.reason);
        installButtons.push(
          <ActionButton
            key="install"
            label="Install"
            disabled={!canInstall || reqTitle !== null || s.destroyed}
            title={s.destroyed ? DESTROYED_INSTALL_TITLE : reqTitle ?? undefined}
            onClick={() => install(s.id)}
          />,
        );
      }
      actions = (
        <>
          {installButtons}
          {worksAgainButton(s)}
          {s.destroyed && repairButton(s.id, false)}
          <ActionButton label={sellLabel(s.destroyed)} disabled={!canAct} onClick={() => sell(s.id)} />
        </>
      );
    }
    const hint = characterId && s.destroyed ? repairText(s.id) : null;
    return (
      <ItemRow
        key={s.id}
        state={s}
        display={display(s.id)}
        isFoundation
        actions={actions}
        confirm={hint ? <p className="text-[9px] text-[#3a6a80] pl-1" style={RAJ}>{hint}</p> : undefined}
      />
    );
  }

  /** The rolled Humanity Loss before it is taken (#292, #546). Cancel keeps the server's roll; the next Install shows it again. */
  function renderChoice(c: PendingChoice) {
    const v = hlRollView(c.roll, humanityModel.current, humanityModel.baseEmp);
    return (
      <ScanPanel>
        <SectionLabel label={`Humanity Loss: ${c.name}${sideSuffix(c.side ?? null)}`} />
        <div className="px-3 py-2 space-y-1.5">
          <p className="text-[11px] text-[#a8c4d4]" style={MONO}>{v.rollText}</p>
          <p className="text-[10px] text-[#8ab4c4]" style={MONO}>
            Humanity {humanityModel.current} -&gt; {v.after}, EMP {v.empBefore} -&gt; {v.empAfter}
          </p>
          <div className="flex gap-1.5">
            <ActionButton label={`Install (-${v.amount})`} disabled={busy || gmControlled} onClick={takeRoll} />
            <ActionButton label="Cancel" disabled={busy} onClick={() => setChoice(null)} />
          </div>
        </div>
      </ScanPanel>
    );
  }

  /** The live catalog row is where the server looks first, by the row's own key. */
  function surgeryVenue(id: string) {
    const item = itemById.get(id);
    return item ? venueOf(isUnpricedKey(item.item_key) ? null : findCatalogByName(getCyberware(), item.item_name), item.item_data) : null;
  }

  function renderSurgery(s: NonNullable<typeof surgery>) {
    return (
      <ScanPanel>
        <SectionLabel label={`Surgeon: ${s.name}${sideSuffix(s.side ?? null)}`} />
        <div className="px-3 py-2">
          <SurgeonPicker
            key={s.id} what="install" venue={surgeryVenue(s.id)} character={character} balance={balance}
            inCampaign={campaignId !== undefined} disabled={busy || gmControlled} go="Continue"
            onGo={(order) => void rollFor({ ...s, order })} onCancel={() => setSurgery(null)}
          />
        </div>
      </ScanPanel>
    );
  }

  return (
    <div className="space-y-2 pt-3">
      {/* Humanity */}
      <HumanityPanel model={humanityModel} therapy={therapyControls} />

      {characterId && !hlActionsEnabled && (
        <p className="text-[10px] text-[#ffb627] px-1" style={RAJ}>
          Re-assign the character to this campaign to track Humanity Loss.
        </p>
      )}

      {(surgery || choice) && (
        // The row that was clicked can be far down the tab
        <div key={surgery ? `surgery-${surgery.id}` : 'choice'} ref={showPanel} className="scroll-mt-3">
          {surgery ? renderSurgery(surgery) : choice && renderChoice(choice)}
        </div>
      )}

      {/* Filter chips + search */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap gap-1">
          {filterCategories.map((cat) => (
            <button
              key={cat.value}
              onClick={() => setActiveFilter(cat.value)}
              className={`text-[9px] tracking-[0.12em] uppercase px-2 py-0.5 border transition-colors ${
                activeFilter === cat.value
                  ? 'border-[#00f0ff]/60 text-[#00f0ff] bg-[#00f0ff]/10'
                  : 'border-[#2a4a5a] text-[#3a6a80] hover:border-[#00f0ff]/30 hover:text-[#00f0ff]/70'
              }`}
              style={RAJ}
            >
              {cat.label}
            </button>
          ))}
        </div>
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search augmentations…"
          className="w-full bg-[#0a1018] border border-[#1a2a3a] text-[10px] text-[#5a8a9a] placeholder-[#2a4a5a] px-2 py-1 outline-none focus:border-[#00f0ff]/30 transition-colors"
          style={MONO}
        />
      </div>

      {messages}

      {/* Critical Injuries that keep cyberware out (#293, #315): never destroys anything by itself */}
      {injuryPanel.length > 0 && (
        <ScanPanel>
          <SectionLabel label="Critical Injuries and cyberware" />
          <div className="px-3 py-2 space-y-1.5">
            {injuryPanel.map((h) => (
              <div key={h.foundation} className="space-y-1">
                {h.lines.map((line) => (
                  <p key={line} className="text-[10px] text-[#ffb627]" style={RAJ}>{line}</p>
                ))}
                {characterId && h.targets.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[9px] text-[#3a6a80]" style={RAJ}>{h.foundation}:</span>
                    {h.targets.map((t) => (
                      <ActionButton
                        key={t.id}
                        label={t.label}
                        danger
                        disabled={!canAct || !campaignId || conditionConfirm !== null}
                        title={campaignId ? undefined : NEEDS_CAMPAIGN}
                        onClick={() => setConditionConfirm({ id: t.id, kind: 'destroy', origin: 'injury' })}
                      />
                    ))}
                  </div>
                )}
                {h.targets.map((t) => {
                  const s = stateById.get(t.id);
                  return s ? <div key={t.id}>{conditionConfirmFor(s, 'injury')}</div> : null;
                })}
              </div>
            ))}
          </div>
        </ScanPanel>
      )}

      {skillChips.length > 0 && (
        <ScanPanel>
          <SectionLabel label="Skill Chips" />
          <div className="px-3 py-2 space-y-1.5">
            {skillChips.map(({ state: s, level, skill }) => (
              <div key={s.id} className="text-[10px] text-[#8ab4c4]" style={MONO}>
                {skill !== undefined
                  ? `${s.name}: ${skill}, level ${level}${s.working ? '' : ' (not working)'}`
                  : (
                    <div className="space-y-1">
                      <span>{s.name}, level {level}: which Skill was it made for? It cannot be changed afterwards.</span>
                      {characterId && (
                        <ChipSkillPicker
                          chipName={s.name} action="Set for good" disabled={!canAct}
                          onChoose={(chosen) => void run(async () => {
                            await nameSkillChip(characterId, s.id, chosen);
                            setNotice(`${s.name}: ${chosen}.`);
                            onCharacterChanged?.();
                          })}
                        />
                      )}
                    </div>
                  )}
              </div>
            ))}
          </div>
        </ScanPanel>
      )}

      {characterId && holders.length + blades.length + guns.length > 0 && (
        <ScanPanel>
          <SectionLabel label="Cyberweapons" />
          <div className="px-3 py-2 space-y-2 text-[10px] text-[#8ab4c4]" style={MONO}>
            {holders.map((s) => (
              <CyberweaponHolder
                key={s.id} state={s} items={items} disabled={!canAct || gmControlled}
                onChange={(change, done) => void run(async () => {
                  await changeHolder(characterId, s.id, change);
                  const dive = useNetrunningStore.getState();
                  if (campaignId && dive.state?.active) await dive.fetchState(campaignId); // #553: loading a gun takes the Turn's Action
                  setNotice(done);
                  onCharacterChanged?.();
                })}
              />
            ))}
            {guns.map((s) => (
              <div key={`gun-${s.id}`}>
                <span>{s.name}{sideSuffix(s.side)}</span>
                <AttachmentLine
                  campaignId={campaignId} weapon={items.find((i) => i.id === s.id)!} entry={undefined} builtIn={false} disabled={!canAct || gmControlled}
                  implant={{ takes: s.rules.takes, ...(s.destroyed ? { noFit: CYBERWEAPON_ERRORS.BROKEN } : {}), ...(s.covered ? { noChange: WORN_ERRORS.COVERED } : {}) }}
                />
              </div>
            ))}
            {blades.map((s) => (
              <div key={`coat-${s.id}`}>
                <span>{s.name}{sideSuffix(s.side)}</span>
                <CoatLine characterId={characterId} weaponId={s.id} coat={coatedWith(items.find((i) => i.id === s.id)?.item_data)} vials={vials} disabled={!canAct || gmControlled} />
              </div>
            ))}
          </div>
        </ScanPanel>
      )}

      {wornPieces.length > 0 && (
        <ScanPanel>
          <SectionLabel label="In something you wear" sub={`${wornPieces.length} items`} />
          <div className="px-3 py-2 space-y-1 text-[10px] text-[#8ab4c4]" style={MONO}>
            {wornPieces.map((s) => (
              <div key={s.id} className="flex flex-wrap items-center gap-2">
                <span>{s.name}: in {itemById.get(s.wornIn!)?.item_name}{sideSuffix(s.side)}{s.working ? '' : `, ${inactiveLabel(s)}`}</span>
                {worksAgainButton(s)}
                {s.destroyed && repairButton(s.id, false)}
              </div>
            ))}
            <p style={RAJ}>They cost no Humanity. Put them in and take them out on the Gear tab.</p>
          </div>
        </ScanPanel>
      )}

      {/* No-results state when filter/search yields nothing */}
      {sortedTypes.length === 0 && visibleNotInstalled.length === 0 && (
        <div className="pt-4 text-center">
          <span className="text-[10px] tracking-[0.16em] uppercase text-[#2a4a5a]" style={RAJ}>
            No results
          </span>
        </div>
      )}

      {/* Installed cyberware by type */}
      {sortedTypes.map((type) => {
        const members = byType.get(type) ?? [];
        const count = members.reduce((sum, n) => sum + (n.kind === 'instance' ? n.inst.ownerIds.length + n.children.length : 1), 0);
        return (
          <ScanPanel key={type}>
            <SectionLabel label={titleCase(type)} sub={`${count} installed`} />
            <div className="px-3 py-2 space-y-2">
              {members.map((n) => {
                if (n.kind === 'instance') return renderInstance(n);
                const ctl = installedControls(n.state);
                return (
                  <ItemRow
                    key={n.key}
                    state={n.state}
                    display={display(n.state.id)}
                    hlTaken={hlTakenById.get(n.state.id)}
                    isFoundation
                    actions={ctl.actions}
                    confirm={ctl.confirm}
                  />
                );
              })}
            </div>
          </ScanPanel>
        );
      })}

      {/* Owned but not installed */}
      {visibleNotInstalled.length > 0 && (
        <ScanPanel>
          <SectionLabel label="Not installed" sub={`${visibleNotInstalled.length} items`} />
          <div className="px-3 py-2 space-y-1">
            {campaignId !== undefined && (
              <p className="text-[10px] text-[#8ab4c4]" style={RAJ}>
                Installing takes {SURGERY_HOURS} hours of surgery; a chip, or a Cyberarm on a Quick Change Mount, takes an Action.
              </p>
            )}
            {visibleNotInstalled.map(renderNotInstalled)}
          </div>
        </ScanPanel>
      )}

      {selling && characterId && <SellDialog key={selling.id} item={selling} characterId={characterId} campaignId={campaignId} onClose={() => setSelling(null)} />}

      {/* Option Slots of each body location (#544) */}
      <BodySlotPanel states={states} />

      {/* Install more CTA */}
      {onNavigate && (
        <button
          onClick={() => onNavigate('market', 'cyberware')}
          className="w-full text-[10px] tracking-[0.14em] uppercase border border-dashed border-[#00f0ff]/15 text-[#00f0ff]/35 hover:text-[#00f0ff]/60 hover:border-[#00f0ff]/30 py-2 rounded-sm transition-all"
          style={RAJ}
        >
          + Install More Augmentations
        </button>
      )}
    </div>
  );
}

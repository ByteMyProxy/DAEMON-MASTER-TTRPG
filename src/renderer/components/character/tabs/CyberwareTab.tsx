import { useState, useEffect, useMemo } from 'react';
import { useInventoryStore } from '@/state/inventoryStore';
import { useCyberwareLookup } from '@/hooks/useCyberwareLookup';
import { countBodySlots, BODY_SLOT_LIMIT } from '@shared/utils/cyberware';
import {
  readCyberware,
  foundationInstances,
  installCandidates,
  validateInstall,
  uninstallCascade,
  seededInstallColumns,
  type CyberwareRowInput,
  type CyberwareState,
  type FoundationInstance,
  type Side,
} from '@shared/data/cyberwareInstall';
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

const HUMANITY_ZONES = [
  { min: 41, label: 'NOMINAL',        color: '#00f0ff' },
  { min: 21, label: 'DETACHED',       color: '#5ba4d8' },
  { min: 11, label: 'DISSOCIATIVE',   color: '#ffb627' },
  { min:  0, label: 'CYBERPSYCHOSIS', color: '#f03a47' },
] as const;

const VENUE_STYLE: Record<InstallVenue, string> = {
  mall:     'text-[#4a7a9a] border-[#4a7a9a]/50',
  clinic:   'text-[#ffb627] border-[#ffb627]/50',
  hospital: 'text-[#f03a47] border-[#f03a47]/50',
};

const RAJ = { fontFamily: "'Rajdhani', sans-serif" };
const MONO = { fontFamily: "'JetBrains Mono', monospace" };

/* ── Row display helpers ────────────────────────────────────────────────────── */

function readDisplay(itemData: string | null): RowDisplay {
  let parsed: unknown = null;
  try {
    parsed = itemData ? JSON.parse(itemData) : null;
  } catch {
    /* malformed JSON: safe defaults */
  }
  const p = (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed))
    ? parsed as { type?: unknown; humanity_cost?: unknown; humanity_loss?: unknown; install?: unknown }
    : {};
  const install = p.install === 'mall' || p.install === 'clinic' || p.install === 'hospital' ? p.install : undefined;
  return {
    type: typeof p.type === 'string' && p.type !== '' ? p.type : 'Other',
    humanityCost: typeof p.humanity_cost === 'number' ? p.humanity_cost
      : typeof p.humanity_loss === 'string' ? p.humanity_loss : '?',
    install,
  };
}

function displayOf(map: ReadonlyMap<string, RowDisplay>, id: string): RowDisplay {
  return map.get(id) ?? { type: 'Other', humanityCost: '?' };
}

function sideLabel(side: Side | null): string {
  return side ? ` (${side})` : '';
}

function inactiveLabel(s: CyberwareState): string | null {
  if (s.working || !s.installed) return null;
  switch (s.inactiveReason) {
    case 'needs_pair': return 'inactive: needs pair';
    case 'invalid_placement': return 'inactive: invalid placement';
    case 'destroyed': return 'inactive: destroyed';
    case 'cross_slot_missing': return `inactive: needs ${(s.rules.cross_slots ?? []).join(', ')}`;
    default: return `inactive: needs ${s.rules.requires ?? 'foundation'}`;
  }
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

function HumanityPanel({
  humanity,
  maxHumanity,
  totalHlCost,
  baseEmp,
}: {
  humanity?: number;
  maxHumanity: number;
  totalHlCost: number;
  baseEmp: number;
}) {
  const current = humanity ?? maxHumanity;
  const pct = Math.max(0, Math.min(current / maxHumanity, 1));
  const zone = HUMANITY_ZONES.find((z) => current > z.min) ?? HUMANITY_ZONES[3];
  const effectiveEmp = Math.floor(current / 10);

  return (
    <ScanPanel>
      <SectionLabel label="Humanity Status" />
      <div className="px-3 py-2.5 space-y-2">
        <div className="flex items-center gap-3">
          <div className="flex-1 h-1.5 bg-[#0f1620] rounded-none overflow-hidden">
            <div
              className="h-full rounded-none transition-all duration-500"
              style={{
                width: `${pct * 100}%`,
                backgroundColor: zone.color,
                boxShadow: `0 0 8px ${zone.color}60`,
              }}
            />
          </div>
          <span
            className="text-sm font-bold tabular-nums min-w-[2.5ch] text-right"
            style={{ color: zone.color, ...MONO }}
          >
            {current}/{maxHumanity}
          </span>
        </div>

        <div className="flex items-center justify-between">
          <div className="flex gap-5">
            <div>
              <span className="text-[10px] tracking-[0.12em] uppercase text-[#5a8a9a] block" style={RAJ}>
                HL Cost
              </span>
              <span className="text-xs tabular-nums text-[#f03a47]" style={MONO}>
                -{totalHlCost}
              </span>
            </div>
            <div>
              <span className="text-[10px] tracking-[0.12em] uppercase text-[#5a8a9a] block" style={RAJ}>
                Remaining
              </span>
              <span className="text-xs tabular-nums" style={{ color: zone.color, ...MONO }}>
                {current}
              </span>
            </div>
            <div>
              <span className="text-[10px] tracking-[0.12em] uppercase text-[#5a8a9a] block" style={RAJ}>
                EMP
              </span>
              <span className="text-xs tabular-nums text-[#a8c4d4]" style={MONO}>
                {effectiveEmp}/{baseEmp}
              </span>
            </div>
          </div>
          <span className="text-[9px] font-semibold tracking-[0.16em] uppercase" style={{ color: zone.color, ...RAJ }}>
            {zone.label}
          </span>
        </div>
      </div>
    </ScanPanel>
  );
}

/* ── Uninstall confirm ──────────────────────────────────────────────────────── */

function UninstallConfirm({
  name,
  side,
  cascaded,
  onConfirm,
  onCancel,
}: {
  name: string;
  side: Side | null;
  cascaded: number;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex items-center gap-2 px-2 py-1.5 rounded-sm border border-[#f03a47]/40 bg-[#f03a47]/5 mt-0.5">
      <span className="text-[10px] tracking-[0.08em] flex-1 text-[#f03a47]" style={RAJ}>
        Uninstall {name}{sideLabel(side)}? This also uninstalls {cascaded} {cascaded === 1 ? 'option' : 'options'}.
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
}: {
  state: CyberwareState;
  display: RowDisplay;
  isFoundation?: boolean;
  isLast?: boolean;
  slot?: { used: number; total: number };
  actions?: React.ReactNode;
  confirm?: React.ReactNode;
}) {
  const inactive = inactiveLabel(state);
  const hlDisplay = typeof display.humanityCost === 'number'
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
          {sideLabel(state.side)}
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

function BodySlotPanel({ used, limit }: { used: number; limit: number }) {
  const pct = used / limit;
  const color = pct >= 1 ? '#f03a47' : pct >= 0.75 ? '#ffb627' : '#00f0ff';
  return (
    <ScanPanel>
      <div className="flex items-center gap-3 px-3 py-2">
        <span className="text-[9px] tracking-[0.18em] uppercase text-[#3a5a6a] w-20 flex-shrink-0" style={RAJ}>
          Body Slots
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
    </ScanPanel>
  );
}

/* ── Main Component ─────────────────────────────────────────────────────────── */

interface CyberwareTabProps {
  character: CyberpunkCharacter;
  characterId?: string;
  onNavigate?: (tab: ValidTab, category?: string, search?: string, foundation?: string) => void;
}

/** A top-level entry of a type section: a foundation instance or an installed item outside any instance. */
type Node =
  | { kind: 'instance'; key: string; type: string; inst: FoundationInstance; owner: CyberwareState; children: CyberwareState[] }
  | { kind: 'single'; key: string; type: string; state: CyberwareState };

function titleCase(type: string): string {
  return type.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
}

export function CyberwareTab({ character, characterId, onNavigate }: CyberwareTabProps) {
  const { items, fetchInventory, sellItem, installCyberware, uninstallCyberware } = useInventoryStore();
  const lookup = useCyberwareLookup();
  const [activeFilter, setActiveFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [pickerKey, setPickerKey] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (characterId) void fetchInventory(characterId);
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

  const states = useMemo(() => readCyberware(rows, lookup), [rows, lookup]);
  const instances = useMemo(() => foundationInstances(states), [states]);

  const displayById = useMemo(
    () => new Map(rows.map((r) => [r.id, readDisplay(r.item_data)])),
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

  const notInstalled = useMemo(() => states.filter((s) => !s.installed), [states]);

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

  // Base EMP (never mutated by cyberware); effective EMP derived in HumanityPanel
  const baseEmp = character.stats?.EMP ?? 4;

  // Max humanity derived from character's EMP stat; fallback 40 (EMP 4 default)
  const maxHumanity = baseEmp * 10;

  // Total HL cost (only numeric values; dice strings excluded until #292)
  const totalHlCost = rows.reduce((sum, r) => {
    const cost = display(r.id).humanityCost;
    return typeof cost === 'number' ? sum + cost : sum;
  }, 0);

  // Body slot count (internal + external + fashionware)
  const bodySlotUsed = countBodySlots(
    states.map((s) => ({ name: s.name, type: display(s.id).type, humanity_cost: 0, active: s.installed })),
  );

  const canAct = !!characterId && !busy;

  async function run(action: () => Promise<void>) {
    if (!characterId) return;
    setBusy(true);
    setActionError(null);
    try {
      await action();
      setPickerKey(null);
      setConfirmId(null);
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const install = (id: string, side?: Side) => run(() => installCyberware(characterId!, id, side));
  const uninstall = (id: string) => run(() => uninstallCyberware(characterId!, id));
  const sell = (id: string) => run(() => sellItem(characterId!, id));

  /** Uninstall straight away, or ask first when options would be uninstalled with it. */
  function requestUninstall(id: string) {
    if (uninstallCascade(states, id).length > 1) setConfirmId(id);
    else void uninstall(id);
  }

  function uninstallControls(s: CyberwareState) {
    if (!characterId) return { actions: undefined, confirm: undefined };
    const cascaded = uninstallCascade(states, s.id).length - 1;
    return {
      actions: confirmId === s.id ? undefined : (
        <ActionButton label="Uninstall" danger disabled={!canAct} onClick={() => requestUninstall(s.id)} />
      ),
      confirm: confirmId === s.id ? (
        <UninstallConfirm
          name={s.name}
          side={s.side}
          cascaded={cascaded}
          onConfirm={() => void uninstall(s.id)}
          onCancel={() => setConfirmId(null)}
        />
      ) : undefined,
    };
  }

  /* Empty state — no augmentations at all */
  if (rows.length === 0) {
    return (
      <div className="pt-8 flex flex-col items-center gap-3">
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
    );
  }

  function renderInstance(n: Extract<Node, { kind: 'instance' }>) {
    const { inst, owner, children } = n;
    const pickerOpen = pickerKey === inst.key;
    const candidates = pickerOpen ? installCandidates(states, { parentName: inst.name, side: inst.side }) : [];
    const typeLabel = titleCase(n.type).toUpperCase();
    const ownerCount = inst.ownerIds.length;
    const ctl = uninstallControls(owner);
    return (
      <div key={inst.key}>
        <ItemRow
          state={ownerCount > 1 ? { ...owner, name: `${inst.name} ×${ownerCount}` } : owner}
          display={display(owner.id)}
          isFoundation
          slot={{ used: inst.used, total: inst.capacity }}
          actions={ctl.actions}
          confirm={ctl.confirm}
        />
        {(children.length > 0 || inst.free > 0) && (
          <div className="pl-1 mt-0.5 space-y-0.5">
            {children.map((child, ci) => {
              const childCtl = uninstallControls(child);
              return (
                <ItemRow
                  key={child.id}
                  state={child}
                  display={display(child.id)}
                  isLast={ci === children.length - 1 && inst.free === 0}
                  actions={childCtl.actions}
                  confirm={childCtl.confirm}
                />
              );
            })}
            {inst.free > 0 && characterId && (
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
                ) : candidates.map((c) => (
                  <div key={c.id} className="flex items-center gap-2">
                    <span className="text-[10px] flex-1 truncate text-[#8ab4c4]" style={MONO}>{c.name}</span>
                    <ActionButton
                      label="Install"
                      disabled={!canAct}
                      onClick={() => void install(c.id, c.needsSide && inst.side ? inst.side : undefined)}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  function renderNotInstalled(s: CyberwareState) {
    let actions: React.ReactNode = null;
    if (characterId) {
      const isOption = s.rules.requires !== undefined && s.rules.foundational !== true;
      const installButtons: React.ReactNode[] = [];
      if (isOption && s.rules.meat_limb !== true) {
        installButtons.push(
          <span key="from" className="text-[9px] text-[#3a6a80]" style={RAJ}>Install from {s.rules.requires}</span>,
        );
      } else if (s.needsSide) {
        for (const side of ['left', 'right'] as const) {
          const check = validateInstall(states, s.id, side);
          const taken = !check.ok && check.reason === 'side_taken';
          installButtons.push(
            <ActionButton
              key={side}
              label={`Install ${side === 'left' ? 'L' : 'R'}`}
              disabled={!canAct || taken}
              title={taken ? 'That side is already taken' : undefined}
              onClick={() => void install(s.id, side)}
            />,
          );
        }
      } else {
        installButtons.push(
          <ActionButton key="install" label="Install" disabled={!canAct} onClick={() => void install(s.id)} />,
        );
      }
      actions = (
        <>
          {installButtons}
          <ActionButton label="Sell" disabled={!canAct} onClick={() => void sell(s.id)} />
        </>
      );
    }
    return <ItemRow key={s.id} state={s} display={display(s.id)} isFoundation actions={actions} />;
  }

  return (
    <div className="space-y-2 pt-3">
      {/* Humanity */}
      <HumanityPanel
        humanity={character.humanity}
        maxHumanity={maxHumanity}
        totalHlCost={totalHlCost}
        baseEmp={baseEmp}
      />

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

      {actionError && (
        <p className="text-xs text-danger px-1" role="alert">{actionError}</p>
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
                const ctl = uninstallControls(n.state);
                return (
                  <ItemRow
                    key={n.key}
                    state={n.state}
                    display={display(n.state.id)}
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
            {visibleNotInstalled.map(renderNotInstalled)}
          </div>
        </ScanPanel>
      )}

      {/* Body slot counter */}
      <BodySlotPanel used={bodySlotUsed} limit={BODY_SLOT_LIMIT} />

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

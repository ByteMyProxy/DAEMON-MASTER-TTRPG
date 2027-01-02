import { rankIn, readRoleRanks } from '@shared/rules/roleRanks';
import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, FileText, Moon, TrendingUp } from 'lucide-react';
import { apiClient } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { timePassed } from '@/lib/campaignCharacter';
import { livingEventText } from '@shared/rules/livingEvents';
import { repairDoneText } from '@/lib/repairText';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { QUICK_VIEW_STRIP, QUICK_VIEW_WIDTH, quickViewLayout, useQuickViewStore } from '@/state/quickViewStore';
import { useSessionStore } from '@/state/sessionStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useCharacterTrackers } from '@/lib/useCharacterTrackers';
import { trackerText, type Tracker } from '@/lib/trackers';
import { useInventoryRows, type InventoryRow } from '@/lib/useInventoryRows';
import { useQuickViewData, type QuickViewData } from '@/lib/useQuickViewData';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { coreGateState } from '@/components/onboarding/featureGate';
import { programOfRow, toDeckRows } from '@/components/character/tabs/deckView';
import { HospitalNight } from '@/components/combat/HospitalNight';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { getCyberware, getProgramByName } from '@shared/data/GameDataLoader';
import { cachedCyberwareLookup } from '@shared/data/cyberwareInstall';
import { deckLabel, loadedRows, ownedDecks, pickDeck } from '@shared/netrunning/deck';
import type { CyberpunkCharacter } from '@shared/types/character';
import { levelText } from '@shared/rules/reputation';
import { stasisLine, stasisOverText } from '@shared/combat/stasis';
import { exposureText } from '@shared/combat/exposure';
import type { HospitalView } from '@shared/rules/services';
import type { RestResult } from '@shared/types/combat';
import { restState } from '@/pages/combatHelpers';
import { druggedText } from '@shared/combat/doses';
import { drugEffectLines, NO_DRUG_EFFECTS } from '@shared/rules/drugEffects';
import { streetDrugText } from '@shared/rules/streetDrugs';

/** Which extra section the focused window asks for (#55); other windows show none. */
function sectionFor(componentKey: string | undefined): 'combat' | 'netrun' | 'campaign' | null {
  switch (componentKey) {
    case 'combat': return 'combat';
    case 'netrunning':
    case 'netrunningWindow': return 'netrun';
    case 'dashboard': return 'campaign';
    default: return null;
  }
}

function initials(name: string | undefined): string {
  const letters = (name ?? '').split(/\s+/).map((w) => /[\p{L}\p{N}]/u.exec(w)?.[0] ?? '').join('');
  return Array.from(letters).slice(0, 2).join('').toUpperCase() || '?';
}

function hpColor(pct: number): string {
  if (pct > 50) return 'bg-neon-cyan';
  return pct >= 25 ? 'bg-amber' : 'bg-danger';
}

function moneyColor(balance: number | null): string {
  if (balance === null) return 'text-text-muted';
  if (balance > 1000) return 'text-neon-green';
  return balance >= 100 ? 'text-amber' : 'text-danger';
}

function Row({ label, value, className = 'text-text-primary' }: { label: string; value: ReactNode; className?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-xs text-text-muted shrink-0">{label}</dt>
      <dd className={`text-sm tabular-nums text-right min-w-0 break-words ${className}`}>{value}</dd>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-border px-3 py-2 space-y-1">
      <h3 className="text-xs font-semibold text-neon-cyan">{title}</h3>
      {children}
    </section>
  );
}

function LuckValue({ luck }: { luck: Tracker | null }) {
  return <Row label="Luck" value={trackerText(luck)} className={luck?.current === 0 ? 'text-danger' : 'text-text-primary'} />;
}

function CombatSection({ data }: { data: QuickViewData }) {
  const encounter = useCombatStore((s) => s.encounter);
  const player = encounter?.campaign_id === data.campaignId
    ? encounter.combatants.find((c) => c.kind === 'player')
    : undefined;
  const weapons = (data.combat?.weapons ?? []).filter((w) => w.equipped);
  return (
    <Section title="Combat">
      <dl><Row label="Initiative" value={player?.initiative ?? 'Not rolled'} /></dl>
      {weapons.length === 0
        ? <p className="text-xs text-text-muted">No weapon equipped</p>
        : (
          <ul className="space-y-0.5">
            {weapons.map((w) => (
              <li key={w.inventory_id} className="text-sm text-text-primary break-words">
                {w.name}{w.damage ? ` · ${w.damage}` : ''}
                {w.jammed && <span className="text-danger"> · jammed</span>}
              </li>
            ))}
          </ul>
        )}
    </Section>
  );
}

/** "Solo · rank 4"; the newest Role first. */
function rolesLine(character: CyberpunkCharacter): string {
  const ranks = readRoleRanks(character).reverse();
  return ranks.length > 0 ? ranks.map((r) => `${r.role} · rank ${r.gains.length}`).join(', ') : character.role ?? 'No role';
}

function NetrunSection({ character, rows, rowsReady }: { character: CyberpunkCharacter; rows: InventoryRow[]; rowsReady: boolean }) {
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  const { deck, programs } = useMemo(() => {
    const own = toDeckRows(rows);
    const programOf = programOfRow(getProgramByName);
    const decks = ownedDecks(own, programOf, cachedCyberwareLookup(getCyberware()));
    const picked = pickDeck(decks);
    return picked
      ? { deck: deckLabel(picked), programs: loadedRows(own, picked, programOf).map((r) => r.item_name) }
      : { deck: decks.length > 1 ? 'Several, none equipped' : null, programs: [] };
  }, [rows, catalogVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Section title="Netrunning">
      <dl>
        <Row label="Interface" value={rankIn(character, 'Netrunner') ?? '—'} />
        <Row label="Deck" value={rowsReady ? deck ?? 'None' : '—'} />
      </dl>
      {programs.length > 0 && (
        <ul className="space-y-0.5">
          {programs.map((p, i) => <li key={`${p}-${i}`} className="text-sm text-text-primary break-words">{p}</li>)}
        </ul>
      )}
    </Section>
  );
}

function CampaignSection({ data }: { data: QuickViewData }) {
  const session = useSessionStore((s) => s.currentSession);
  return (
    <Section title="Campaign">
      <dl>
        <Row label="In-game date" value={data.combat?.game_date ?? '—'} />
        <Row label="Session" value={session ? session.name ?? 'Active' : 'None'} />
        <Row label="Reputation" value={data.reputation ? levelText(data.reputation) : '—'} />
        <Row label="Corpo heat" value={data.heat ? data.heat.level.toFixed(1) : '—'} />
      </dl>
    </Section>
  );
}

function RestDialog({ campaignId, visit, state, onClose }: { campaignId: string; visit?: HospitalView | null; /** Whether it would heal (#535). */ state?: string; onClose: () => void }) {
  const [inBed, setInBed] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [healed, setHealed] = useState<RestResult | null>(null);
  async function rest() {
    setBusy(true);
    setError(null);
    try {
      setHealed(await apiClient.post<RestResult>('/api/game/rest', { campaign_id: campaignId, pushed: false, ...(visit && inBed ? { in_hospital: true } : {}) }));
      await timePassed(campaignId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rest failed');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rest until the end of the day?</DialogTitle>
          <DialogDescription>
            {healed
              ? [`Healed ${healed.healed} HP (${healed.hp_before} to ${healed.hp_before + healed.healed}).`, ...(healed.exposure ? [exposureText(healed.exposure)] : []), ...(healed.stasis_over ? [stasisOverText(healed.stasis_over)] : []), ...(healed.repairs ?? []).map(repairDoneText), ...(healed.living ?? []).map(livingEventText)].join(' ')
              : `${state ?? 'A full day of rest heals a stabilized character.'} Injuries that were only patched up act again. Luck comes back at the next game session, not from rest.`}
          </DialogDescription>
        </DialogHeader>
        {!healed && <HospitalNight visit={visit} checked={inBed} onChange={setInBed} />}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <DialogFooter>
          {healed
            ? <Button onClick={onClose}>Close</Button>
            : (
              <>
                <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
                <Button onClick={() => void rest()} disabled={busy}>{busy ? 'Resting…' : 'Rest'}</Button>
              </>
            )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Details({ data, character, version }: { data: QuickViewData; character: CyberpunkCharacter; version: number }) {
  const [resting, setResting] = useState(false);
  const openWindow = useWindowManagerStore((s) => s.openWindow);
  const focused = useWindowManagerStore((s) => s.windows.find((w) => w.focused && !w.minimized)?.componentKey);
  const signal = useOnboardingStore((s) => s.signal);
  const settled = useOnboardingStore((s) => s.settled);
  const coreOpen = coreGateState(signal, settled) === 'open';
  const inventory = useInventoryRows(data.characterId, String(version));
  const trackers = useCharacterTrackers(character, inventory);
  const hp = data.combat?.hp ?? character.hp;
  const current = hp?.current ?? 0;
  const max = hp?.max ?? 0;
  const hpPct = max > 0 ? Math.max(0, Math.min(100, (current / max) * 100)) : 0;
  const head = data.combat?.armor.head_sp;
  const body = data.combat?.armor.body_sp;
  const drugged = druggedText(data.combat?.drugged); // #539
  const section = sectionFor(focused);
  // Below 1280 px the panel lies over the windows: close it so the opened one is visible.
  const setOpen = useQuickViewStore((s) => s.setOpen);
  const openSheet = () => { openWindow('character', { campaignId: data.campaignId }); setOpen(false); };
  const spendIp = () => { openWindow('playerIp'); setOpen(false); };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="flex items-center gap-3 px-3 py-3">
        <button
          type="button"
          onClick={openSheet}
          aria-label="Open the character sheet"
          className="flex h-11 w-11 shrink-0 items-center justify-center border border-neon-cyan/50 bg-surface-raised font-bold text-neon-cyan transition-colors hover:bg-neon-cyan/10"
        >
          {initials(character.name)}
        </button>
        <div className="min-w-0">
          <p className="font-bold text-text-primary break-words">{character.name || 'Unnamed'}</p>
          <p className="text-xs text-text-muted">
            {rolesLine(character)}
          </p>
        </div>
      </div>

      <dl className="border-t border-border px-3 py-2 space-y-1">
        <Row label="HP" value={max > 0 ? `${current} / ${max}` : '—'} className={max > 0 && hpPct < 25 ? 'text-danger' : 'text-text-primary'} />
        <div className="h-1.5 w-full bg-void" aria-hidden="true">
          <div className={`h-full ${hpColor(hpPct)}`} style={{ width: `${hpPct}%` }} />
        </div>
        <LuckValue luck={trackers.luck} />
        <Row label="EMP" value={trackerText(trackers.emp)} />
        <Row label="Humanity" value={trackerText(trackers.humanity)} />
        <Row label="Head SP" value={head ? `${head.current} / ${head.max}` : '—'} />
        <Row label="Body SP" value={body ? `${body.current} / ${body.max}` : '—'} />
        <Row
          label="Eurobucks"
          value={data.balance === null ? '—' : `€$ ${data.balance.toLocaleString('en-US')}`}
          className={moneyColor(data.balance)}
        />
        <Row label="IP" value={character.ip ?? 0} />
      </dl>
      {data.combat?.stasis && <p className="px-3 pb-2 text-xs text-warning">{stasisLine(data.combat.stasis)}</p>}
      {drugged && <p className="px-3 pb-2 text-xs text-warning">{drugged}</p>}
      {data.combat?.street_drugs?.map((d) => <p key={d.name} className="px-3 pb-2 text-xs text-warning">{streetDrugText(d)}</p>)}
      {drugEffectLines(data.combat?.drug_effects ?? NO_DRUG_EFFECTS).map((line) => <p key={line} className="px-3 pb-1 text-xs text-text-secondary">{line}</p>)}

      {section === 'combat' && <CombatSection data={data} />}
      {section === 'netrun' && (
        <NetrunSection character={character} rows={inventory.rows} rowsReady={inventory.status === 'ready'} />
      )}
      {section === 'campaign' && <CampaignSection data={data} />}

      <div className="border-t border-border px-3 py-3 space-y-2">
        <Button size="sm" variant="outline" className="w-full" onClick={openSheet}><FileText /> Open sheet</Button>
        <Button
          size="sm" variant="outline" className="w-full" disabled={!coreOpen}
          title={coreOpen ? undefined : 'Needs the Core Rulebook'} onClick={() => setResting(true)}
        >
          <Moon /> Rest
        </Button>
        <Button size="sm" variant="outline" className="w-full" onClick={spendIp}><TrendingUp /> Spend IP</Button>
      </div>
      {resting && <RestDialog campaignId={data.campaignId} visit={data.combat?.hospital} state={restState(data.combat)?.text} onClose={() => setResting(false)} />}
    </div>
  );
}

function Panel({ campaignId, expanded, onToggle }: { campaignId: string; expanded: boolean; onToggle: () => void }) {
  const { data, failed, version } = useQuickViewData(campaignId);
  const character = data?.character ?? null;
  const hp = data?.combat?.hp ?? character?.hp;
  if (!expanded) {
    return (
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={false}
        aria-label="Show the character quick view"
        className="flex h-full w-full flex-col items-center gap-3 py-2 text-text-muted transition-colors hover:text-text-primary"
      >
        <ChevronLeft className="h-4 w-4" />
        {character && (
          <>
            <span className="flex h-8 w-8 items-center justify-center border border-neon-cyan/50 text-xs font-bold text-neon-cyan">
              {initials(character.name)}
            </span>
            {hp && <span className="text-xs tabular-nums text-text-primary" title="Hit Points">{hp.current}<br />HP</span>}
          </>
        )}
      </button>
    );
  }
  return (
    <>
      <div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-1.5">
        <h2 className="text-xs font-semibold text-text-muted">Character</h2>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded
          aria-label="Hide the character quick view"
          className="p-1 text-text-muted transition-colors hover:text-text-primary"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
      {data && character
        ? <Details key={campaignId} data={data} character={character} version={version} />
        : (
          <p role="status" className="px-3 py-3 text-sm text-text-muted">
            {failed ? 'The character could not be loaded.' : data ? 'No character is assigned to this campaign.' : 'Loading…'}
          </p>
        )}
    </>
  );
}

/** The active campaign's character beside every window (#55, #488). Without an active campaign it takes no room. */
export function CharacterQuickView() {
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id ?? null);
  const { collapsed, open, setCollapsed, setOpen, setReserved } = useQuickViewStore();
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const { mode, expanded, reserved } = quickViewLayout(viewportWidth, collapsed, open);
  // Before paint, and before the shell restores a campaign's windows: both use the canvas width that is left.
  useLayoutEffect(() => {
    if (useQuickViewStore.getState().reserved === (campaignId ? reserved : 0)) return;
    setReserved(campaignId ? reserved : 0);
    useWindowManagerStore.getState().refitCanvas();
  }, [campaignId, reserved, setReserved]);

  if (!campaignId || (mode === 'drawer' && !expanded)) return null;
  const overlay = mode !== 'wide' && expanded;
  const toggle = () => (mode === 'wide' ? setCollapsed(!collapsed) : setOpen(!open));
  return (
    <div className="relative shrink-0 transition-[width] duration-200 motion-reduce:transition-none" style={{ width: reserved }}>
      <aside
        aria-label="Character quick view"
        className={`flex h-full flex-col border-l border-border bg-surface transition-[width,translate] duration-200 motion-reduce:transition-none ${overlay ? 'absolute right-0 top-0 z-[150] shadow-2xl' : ''} ${mode === 'drawer' ? 'starting:translate-x-full' : ''}`}
        style={{ width: expanded ? QUICK_VIEW_WIDTH : QUICK_VIEW_STRIP }}
      >
        <ErrorBoundary key={campaignId}>
          <Panel campaignId={campaignId} expanded={expanded} onToggle={toggle} />
        </ErrorBoundary>
      </aside>
    </div>
  );
}

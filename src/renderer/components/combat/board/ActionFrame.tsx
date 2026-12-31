import { createContext, useContext, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { luckToSpend, type LuckPool } from '@/lib/luckPool';
import { oddsText, type Odds } from '@/lib/attackOdds';
import type { CombatantView } from '@shared/types/combat';
import { Panel } from './Panel';

const Slots = createContext<{ pair: HTMLElement | null; bar: HTMLElement | null }>({ pair: null, bar: null });

/**
 * #785: the frame of "Your Action". It stays while what is set up changes shape, so `before` and `more` keep what was typed in them and
 * the focus stays where it is. What is set up puts who acts at whom in the title line (`ActionPair`) and its button in the bar (`ActionBar`).
 */
export function ActionFrame({ before, children, more }: { before?: ReactNode; children: ReactNode; more?: ReactNode }) {
  const [pair, setPair] = useState<HTMLElement | null>(null);
  const [bar, setBar] = useState<HTMLElement | null>(null);
  return (
    <Slots.Provider value={{ pair, bar }}>
      <Panel title="Your Action" aside={<span ref={setPair} className="min-w-0" />} className="min-h-0 flex-1">
        <div className="min-h-0 flex-1 space-y-3 p-3 @4xl:overflow-y-auto">
          {before}
          {children}
          {more}
        </div>
        <div ref={setBar} className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-t border-border bg-surface-raised px-3 py-2 empty:hidden" />
      </Panel>
    </Slots.Provider>
  );
}

const InSlot = ({ of, children }: { of: 'pair' | 'bar'; children: ReactNode }) => {
  const slot = useContext(Slots)[of];
  return slot && createPortal(children, slot);
};
export const ActionPair = ({ children }: { children: ReactNode }) => <InSlot of="pair">{children}</InSlot>;
export const ActionBar = ({ children }: { children: ReactNode }) => <InSlot of="bar">{children}</InSlot>;

const who = (c: CombatantView) => `${c.name}${c.kind === 'player' ? ' (you)' : ''}`;

/** Who acts, and at whom; `instead`: what stands there when it is not one target ('' = nothing). */
export function PairFields({ live, attacker, targets, target, instead, setActor, setTarget }: {
  live: readonly CombatantView[]; attacker?: CombatantView; targets: readonly CombatantView[]; target?: CombatantView; instead?: string;
  setActor: (id: string) => void; setTarget: (id: string) => void;
}) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span id="attack-attacker-label">Who acts</span>
      <Select value={attacker?.id ?? ''} onValueChange={setActor}>
        <SelectTrigger aria-labelledby="attack-attacker-label" className="h-7 w-44 text-left"><SelectValue placeholder="Choose the attacker" /></SelectTrigger>
        <SelectContent>{live.map((c) => <SelectItem key={c.id} value={c.id}>{who(c)}</SelectItem>)}</SelectContent>
      </Select>
      {instead !== undefined ? <span>{instead}</span> : (
        <>
          <span id="attack-target-label">at</span>
          <Select value={target?.id ?? ''} onValueChange={setTarget}>
            <SelectTrigger aria-labelledby="attack-target-label" className="h-7 w-44 text-left"><SelectValue placeholder="No target" /></SelectTrigger>
            <SelectContent>{targets.map((c) => <SelectItem key={c.id} value={c.id}>{who(c)}</SelectItem>)}</SelectContent>
          </Select>
        </>
      )}
    </span>
  );
}

/** Points of Luck for the next roll (#494), a click at a time; nothing without a pool. */
export function LuckStepper({ pool, points, onChange, disabled, second }: { /** #599: for the second chance of the shot. */ second?: boolean; pool: LuckPool | null; points: number; onChange: (points: number) => void; disabled?: boolean }) {
  if (!pool) return null;
  const now = luckToSpend(points, pool);
  const off = disabled || pool.left === 0;
  return (
    <div className="flex items-center gap-1.5 text-sm">
      <span>{second ? 'Luck for it' : 'Luck'}</span>
      <Button variant="outline" size="icon" aria-label={second ? 'Less Luck for the second chance' : 'Less Luck'} disabled={off || now === 0} onClick={() => onChange(luckToSpend(now - 1, pool))}>−</Button>
      <input
        type="number" min={0} max={pool.left} step={1} value={now} disabled={off} aria-label={second ? 'Luck to put aside for the second chance' : 'Luck to spend on this roll'}
        onChange={(e) => onChange(luckToSpend(Math.trunc(Number(e.target.value)) || 0, pool))}
        className="h-9 w-10 border border-border bg-void text-center text-sm font-bold text-text-primary [appearance:textfield] focus:border-input focus:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 [&::-webkit-inner-spin-button]:appearance-none"
      />
      <Button variant="outline" size="icon" aria-label={second ? 'More Luck for the second chance' : 'More Luck'} disabled={off || now === pool.left} onClick={() => onChange(luckToSpend(now + 1, pool))}>+</Button>
      <span className="text-xs text-muted-foreground">of {pool.left}</span>
    </div>
  );
}

/** The chance to hit; `other`: what stands there when no single roll decides. */
export function ChanceLine({ odds, other }: { odds: Odds | null; other?: { need: string; numbers: string } }) {
  const { chance, need, numbers } = odds ? oddsText(odds) : { chance: '—', need: other?.need ?? 'No target', numbers: other?.numbers ?? '' };
  return (
    <div className="flex items-center gap-3" data-odds aria-live="polite">
      <span className="font-display text-[2.75rem] font-bold leading-none text-accent-foreground"><span className="sr-only">Chance: </span>{chance}</span>
      <span className="text-sm leading-snug">
        <strong className="block text-accent-foreground">{need}</strong>
        <span className="text-text-secondary">{numbers}</span>
      </span>
    </div>
  );
}

/** The one button that does it, and the first reason why it cannot be done. */
export function GoButton({ label, why, busy, onClick }: { label: string; why: string; busy: boolean; onClick: () => void }) {
  return (
    <div className="ml-auto flex min-w-0 max-w-full flex-1 flex-col items-end gap-1 @4xl:flex-none">
      {why && <p id="go-why" className="max-w-md text-right text-xs text-warning" role="status">{why}</p>}
      <Button data-action="go" size="lg" className="h-12 max-w-full px-6 font-display text-lg font-bold" aria-describedby={why ? 'go-why' : undefined} disabled={busy || why !== ''} onClick={onClick}>
        <span className="truncate">{busy ? 'Rolling…' : label}</span>
      </Button>
    </div>
  );
}

import { impactResult } from '@shared/rules/charismaticImpact';
import type { PlayerRollBlock } from '@shared/types/chat.js';

const isDigit = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 9;

function validPercentile(p: PlayerRollBlock['percentile']): p is { tens: number; ones: number } {
  return typeof p === 'object' && p !== null && isDigit(p.tens) && isDigit(p.ones);
}

interface PlayerMechanicsCardProps {
  block: PlayerRollBlock;
  onDismiss?: () => void; // undefined = read-only (history view)
}

export function PlayerMechanicsCard({ block, onDismiss }: PlayerMechanicsCardProps) {
  const hasSkill = block.stat !== 0 || block.skill !== 0;

  return (
    <div className="mt-2 border border-neon-green/30 bg-void p-2 text-xs font-mono text-text-muted relative">
      <div className="flex items-center justify-between mb-1">
        <span className="text-neon-green text-xs font-bold tracking-wider">PLAYER ROLL</span>
        <div className="flex items-center gap-2">
          {block.crit && (
            <span className="px-1.5 py-0.5 text-xs border border-warning text-warning animate-pulse">
              CRIT{block.explodingD10 !== undefined ? ` +${block.explodingD10}` : ''}
            </span>
          )}
          {block.fumble && (
            <span className="px-1.5 py-0.5 text-xs border border-danger text-danger">
              FUMBLE{block.penaltyD10 !== undefined ? ` −${block.penaltyD10}` : ''}
            </span>
          )}
          {onDismiss && (
            <button
              onClick={onDismiss}
              className="p-0.5 text-text-muted hover:text-red-400 transition-colors"
              title="Dismiss roll"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      <div className="mb-0.5">
        <span className="text-text-muted">Label: </span>
        <span className="text-neon-green/80">{block.label}</span>
      </div>

      <div className="mb-0.5">
        <span className="text-text-muted">Roll: </span>
        <span className="text-text-primary">{block.expression}</span>
      </div>

      {/* #471: percentile dice (parsePlayerRollFence rebuilds `percentile` from integer digits 0-9) */}
      {validPercentile(block.percentile) && (
        <div className="mb-0.5">
          <span className="text-text-muted">d100: </span>
          <span>tens {block.percentile.tens}, ones {block.percentile.ones}</span>
        </div>
      )}

      {hasSkill && (
        <div className="mb-0.5">
          <span className="text-text-muted">Breakdown: </span>
          <span>
            d10({block.d10})
            {block.explodingD10 !== undefined && ` +crit(${block.explodingD10})`}
            {block.penaltyD10 !== undefined && ` -fumble(${block.penaltyD10})`}
            {` + stat(${block.stat}) + skill(${block.skill})`}
            {/* #468: each named term; old history fences (no `modifiers`) keep the summed mod() text */}
            {block.modifiers && block.modifiers.length > 0
              ? block.modifiers.map((t) => ` + ${t.label}(${t.value > 0 ? `+${t.value}` : t.value})`).join('')
              : block.modifier !== 0 && ` + mod(${block.modifier})`}
            {` = ${block.total}`}
          </span>
        </div>
      )}

      {/* #493: the other side's own roll, and who won */}
      {block.opposed && (
        <>
          <div className="mb-0.5">
            <span className="text-text-muted">{block.opposed.name}, {block.opposed.skill_name}: </span>
            <span>
              d10({block.opposed.d10})
              {block.opposed.explodingD10 !== undefined && ` +crit(${block.opposed.explodingD10})`}
              {block.opposed.penaltyD10 !== undefined && ` -fumble(${block.opposed.penaltyD10})`}
              {` + stat(${block.opposed.stat}) + skill(${block.opposed.skill})`}
              {block.opposed.modifier !== 0 && ` + mod(${block.opposed.modifier})`}
              {` = ${block.opposed.total}`}
            </span>
          </div>
          <div className={block.hit ? 'text-neon-green' : 'text-danger'}>
            {block.total} vs {block.opposed.total} — {block.hit ? 'WON' : 'LOST'}
            {block.total === block.opposed.total && ' (the Defender wins a tie)'}
          </div>
        </>
      )}

      {block.dv !== undefined && (
        <div className={block.hit ? 'text-neon-green' : 'text-danger'}>
          {block.total} vs DV {block.dv} — {block.hit ? 'HIT' : 'MISS'}
        </div>
      )}
      {block.impact && <div>{impactResult(block.impact, block.hit === true)}</div>}
    </div>
  );
}

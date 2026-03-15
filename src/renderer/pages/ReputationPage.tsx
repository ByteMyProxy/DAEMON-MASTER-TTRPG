import { useState } from 'react';
import { useReputationStore } from '@/state/reputationStore';
import { useCampaignStore } from '@/state/campaignStore';
import { apiClient } from '@/lib/api';
import type { HeatConsequenceTier } from '@shared/types/reputation';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

const TIER_ORDER: HeatConsequenceTier[] = ['none', 'surveillance', 'active_pursuit', 'kill_squad'];

const TIER_LABELS: Record<HeatConsequenceTier, string> = {
  none: 'NONE',
  surveillance: 'SURV',
  active_pursuit: 'ACTIVE',
  kill_squad: 'KSQ',
};

const TIER_DESCRIPTIONS: Record<HeatConsequenceTier, string> = {
  none: 'No corpo attention. Move freely.',
  surveillance: 'Being watched. Corpo assets tracking your movements.',
  active_pursuit: 'Agents assigned. Avoid corporate zones.',
  kill_squad: 'Kill order issued. All corpo NPCs are hostile.',
};

function tierTextColor(tier: HeatConsequenceTier | undefined): string {
  switch (tier) {
    case 'kill_squad': return 'text-danger';
    case 'active_pursuit': return 'text-warning';
    case 'surveillance': return 'text-amber-500';
    default: return 'text-neon-green';
  }
}

function tierBorderColor(tier: HeatConsequenceTier): string {
  switch (tier) {
    case 'kill_squad': return 'border-danger';
    case 'active_pursuit': return 'border-warning';
    case 'surveillance': return 'border-amber-500';
    default: return 'border-neon-green';
  }
}

function tierBgColor(tier: HeatConsequenceTier): string {
  switch (tier) {
    case 'kill_squad': return 'bg-danger/20';
    case 'active_pursuit': return 'bg-warning/20';
    case 'surveillance': return 'bg-amber-500/20';
    default: return 'bg-neon-green/20';
  }
}

function heatFillColor(level: number): string {
  if (level >= 9) return 'bg-danger';
  if (level >= 6) return 'bg-warning';
  if (level >= 3) return 'bg-amber-500';
  return 'bg-neon-green';
}

function factionTextColor(mod: number): string {
  if (mod < -3) return 'text-danger';
  if (mod > 3) return 'text-neon-green';
  return 'text-text-muted';
}

function factionBadgeClass(mod: number): string {
  if (mod < -3) return 'border border-danger/50 bg-danger/10 text-danger';
  if (mod > 3) return 'border border-neon-green/50 bg-neon-green/10 text-neon-green';
  return 'border border-border bg-surface text-text-muted';
}

function factionLabel(mod: number): string {
  if (mod < -3) return 'HOSTILE';
  if (mod > 3) return 'FRIENDLY';
  return 'NEUTRAL';
}

export function ReputationPage() {
  const { status, isLoading, error, fetch } = useReputationStore();
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id);
  const [applyingDecay, setApplyingDecay] = useState(false);

  async function handleApplyDowntime() {
    if (!campaignId) return;
    setApplyingDecay(true);
    try {
      await apiClient.post('/api/game/heat-decay', { campaign_id: campaignId });
      await fetch(campaignId);
    } catch {
      // error visible via store if fetch fails
    } finally {
      setApplyingDecay(false);
    }
  }

  if (isLoading) {
    return (
      <div className="p-4 space-y-4">
        {[1, 2, 3].map((i) => (
          <div key={i} className="h-16 bg-surface border border-border animate-pulse" />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4">
        <p className="text-danger text-sm font-mono">{error}</p>
      </div>
    );
  }

  if (!status) {
    return (
      <div className="p-4">
        <p className="text-text-muted italic text-sm">No campaign active.</p>
      </div>
    );
  }

  const { base, faction_modifiers, corpo_heat } = status;
  const { level, decay, sources, consequence_tier } = corpo_heat;
  const factionEntries = Object.entries(faction_modifiers);
  const heatPct = Math.min(100, (level / 10) * 100);
  const decayPct = Math.round(decay * 100);
  const nextCycle = (level * (1 - decay)).toFixed(1);

  return (
    <div className="p-4 space-y-4 overflow-y-auto h-full">
      <div className="flex justify-end">
        <Button
          variant="outline"
          size="sm"
          onClick={handleApplyDowntime}
          disabled={applyingDecay || !campaignId}
          className="border-neon-cyan/50 text-neon-cyan hover:bg-neon-cyan/10 font-mono text-xs uppercase tracking-wider"
        >
          {applyingDecay ? 'APPLYING...' : 'APPLY DOWNTIME'}
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-4">

        {/* ── Left Column ── */}
        <div className="space-y-4">

          {/* Base Reputation */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-xs uppercase tracking-wider text-text-muted">
                Base Reputation
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="font-mono text-5xl text-neon-cyan font-bold">{base}</div>
              <div className="relative h-2 w-full bg-surface border border-border overflow-hidden">
                <div
                  className="h-full bg-neon-cyan transition-all"
                  style={{ width: `${Math.min(100, (base / 10) * 100)}%` }}
                />
              </div>
              <div className="flex justify-between text-xs text-text-muted font-mono">
                <span>0</span>
                <span>5</span>
                <span>10+</span>
              </div>
            </CardContent>
          </Card>

          {/* Faction Standings */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-xs uppercase tracking-wider text-text-muted">
                Faction Standings
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {factionEntries.length === 0 ? (
                <p className="text-xs text-text-muted italic">No factions tracked yet.</p>
              ) : (
                factionEntries.map(([faction, mod]) => (
                  <div key={faction} className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-mono text-text truncate mr-2">{faction}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className={`text-xs font-mono font-bold ${factionTextColor(mod)}`}>
                          {mod >= 0 ? '+' : ''}{mod}
                        </span>
                        <span className={`text-xs px-1.5 py-0.5 font-mono ${factionBadgeClass(mod)}`}>
                          {factionLabel(mod)}
                        </span>
                      </div>
                    </div>
                    {/* Centered bar: center = 0, left = -10, right = +10 */}
                    <div className="relative h-2 w-full bg-surface border border-border overflow-hidden">
                      <div className="absolute top-0 bottom-0 left-1/2 w-px bg-border/60" />
                      {mod > 0 ? (
                        <div
                          className="absolute top-0 h-full bg-neon-green transition-all"
                          style={{ left: '50%', width: `${Math.min(50, (mod / 10) * 50)}%` }}
                        />
                      ) : mod < 0 ? (
                        <div
                          className="absolute top-0 h-full bg-danger transition-all"
                          style={{ right: '50%', width: `${Math.min(50, (-mod / 10) * 50)}%` }}
                        />
                      ) : null}
                    </div>
                    <div className="flex justify-between text-xs text-text-muted font-mono">
                      <span>-10</span>
                      <span>0</span>
                      <span>+10</span>
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>

        {/* ── Right Column ── */}
        <div className="space-y-4">

          {/* Corpo Heat Gauge */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-xs uppercase tracking-wider text-text-muted">
                Corpo Heat
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className={`font-mono text-5xl font-bold ${tierTextColor(consequence_tier)}`}>
                {level.toFixed(1)}
                <span className="text-sm text-text-muted ml-2">/ 10</span>
              </div>

              {/* Heat gauge with tier boundary markers */}
              <div className="relative h-3 w-full bg-surface border border-border overflow-hidden">
                <div
                  className={`h-full transition-all ${heatFillColor(level)}`}
                  style={{ width: `${heatPct}%` }}
                />
                {/* Tier boundary markers at 30% (3), 60% (6), 90% (9) */}
                {[30, 60, 90].map((pct) => (
                  <div
                    key={pct}
                    className="absolute top-0 bottom-0 w-px bg-void/80"
                    style={{ left: `${pct}%` }}
                  />
                ))}
              </div>

              {/* Tier boundary labels */}
              <div className="flex justify-between text-xs text-text-muted font-mono">
                <span>0</span>
                <span className="text-neon-green">3</span>
                <span className="text-amber-500">6</span>
                <span className="text-danger">9</span>
                <span>10</span>
              </div>
            </CardContent>
          </Card>

          {/* Consequence Tier Track */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-xs uppercase tracking-wider text-text-muted">
                Threat Level
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-4 gap-1">
                {TIER_ORDER.map((tier) => {
                  const isActive = tier === consequence_tier;
                  return (
                    <div
                      key={tier}
                      className={`px-1 py-1.5 text-center text-xs font-mono border transition-colors ${
                        isActive
                          ? `${tierBgColor(tier)} ${tierBorderColor(tier)} ${tierTextColor(tier)} font-bold`
                          : 'bg-surface border-border text-text-muted'
                      }`}
                    >
                      {TIER_LABELS[tier]}
                    </div>
                  );
                })}
              </div>
              <p className={`text-xs font-mono ${tierTextColor(consequence_tier)}`}>
                {TIER_DESCRIPTIONS[consequence_tier]}
              </p>
            </CardContent>
          </Card>

          {/* Decay & Sources */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-xs uppercase tracking-wider text-text-muted">
                Heat Sources
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex justify-between text-xs font-mono">
                <span className="text-text-muted">Decay rate</span>
                <span className="text-neon-cyan">−{decayPct}%/cycle</span>
              </div>
              <div className="flex justify-between text-xs font-mono">
                <span className="text-text-muted">Next cycle</span>
                <span className="text-text">~{nextCycle}</span>
              </div>
              <div className="border-t border-border pt-2 space-y-1">
                {sources.length === 0 ? (
                  <p className="text-xs text-text-muted italic">No heat sources recorded.</p>
                ) : (
                  sources.map((source, i) => (
                    <div key={i} className="text-xs font-mono text-text">
                      • {source}
                    </div>
                  ))
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

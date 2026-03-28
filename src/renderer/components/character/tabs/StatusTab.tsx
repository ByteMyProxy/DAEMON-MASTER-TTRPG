import { useEffect } from 'react';
import { Badge } from '@/components/ui/badge';
import { useInventoryStore } from '@/state/inventoryStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import type { CyberpunkCharacter } from '@shared/types/character';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';

interface StatusTabProps {
  character: CyberpunkCharacter;
  characterId?: string;
}

/** Color-scales death save urgency against BODY stat. */
function deathSaveColor(value: number, body: number): string {
  if (value === 0) return '#00f0ff';
  if (value >= 6 || (body > 0 && value / body >= 0.75)) return '#f03a47';
  if (value >= 3 || (body > 0 && value / body >= 0.4)) return '#ffb627';
  return '#5ba4d8';
}

export function StatusTab({ character, characterId }: StatusTabProps) {
  const { balance, refreshBalance } = useInventoryStore();
  const openWindow = useWindowManagerStore((s) => s.openWindow);
  const injuries = character.critical_injuries;
  const wounds = character.wounds;
  const conditions = character.conditions;

  useEffect(() => {
    if (characterId) refreshBalance(characterId);
  }, [characterId, refreshBalance]);

  const deathSave = character.death_save ?? 0;
  const body = character.stats?.BODY ?? 0;
  const dsColor = deathSaveColor(deathSave, body);
  const ebAmount = (characterId ? (balance ?? character.money ?? 0) : character.money ?? 0);

  return (
    <div className="space-y-2 pt-3">

      {/* Critical Injuries */}
      <ScanPanel>
        <SectionLabel
          label="Critical Injuries"
          sub={injuries && injuries.length > 0 ? `${injuries.length} active` : undefined}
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
                    {injury.name}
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
              className="text-2xl font-bold tabular-nums"
              style={{ color: dsColor, fontFamily: "'JetBrains Mono', monospace" }}
            >
              {deathSave}
            </span>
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

        {character.lifepath && (
          <ScanPanel>
            <SectionLabel label="Lifepath" />
            <div className="px-3 py-2">
              <p
                className="text-[10px] text-[#5a8a9a]"
                style={{ fontFamily: "'Rajdhani', sans-serif" }}
              >
                {character.lifepath}
              </p>
            </div>
          </ScanPanel>
        )}
      </div>

    </div>
  );
}

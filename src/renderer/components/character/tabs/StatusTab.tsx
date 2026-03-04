import { useState, useEffect } from 'react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useInventoryStore } from '@/state/inventoryStore';
import { AdjustEBDialog } from '@/components/market/AdjustEBDialog';
import type { CyberpunkCharacter } from '@shared/types/character';

interface StatusTabProps {
  character: CyberpunkCharacter;
  characterId?: string;
}

export function StatusTab({ character, characterId }: StatusTabProps) {
  const { balance, refreshBalance } = useInventoryStore();
  const [adjustOpen, setAdjustOpen] = useState(false);
  const injuries = character.critical_injuries;
  const wounds = character.wounds;
  const conditions = character.conditions;

  useEffect(() => {
    if (characterId) refreshBalance(characterId);
  }, [characterId, refreshBalance]);

  return (
    <div className="space-y-6 pt-4">
      {/* Critical Injuries */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Critical Injuries</CardTitle>
        </CardHeader>
        <CardContent>
          {!injuries || injuries.length === 0 ? (
            <p className="text-sm text-text-muted">No critical injuries</p>
          ) : (
            <div className="space-y-3">
              {injuries.map((injury, i) => (
                <div key={i} className="rounded-md border border-border/50 p-3 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium text-text">{injury.name}</span>
                    <Badge variant="default">{injury.body_part}</Badge>
                    <Badge variant={injury.treated ? 'active' : 'gritty'}>
                      {injury.treated ? 'Treated' : 'Untreated'}
                    </Badge>
                  </div>
                  <p className="text-xs text-text-muted">{injury.effect}</p>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Wounds & Conditions */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Wounds</CardTitle>
          </CardHeader>
          <CardContent>
            {!wounds || wounds.length === 0 ? (
              <p className="text-sm text-text-muted">None</p>
            ) : (
              <ul className="space-y-1">
                {wounds.map((wound, i) => (
                  <li key={i} className="text-sm text-text">• {wound}</li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Conditions</CardTitle>
          </CardHeader>
          <CardContent>
            {!conditions || conditions.length === 0 ? (
              <p className="text-sm text-text-muted">None</p>
            ) : (
              <ul className="space-y-1">
                {conditions.map((condition, i) => (
                  <li key={i} className="text-sm text-text">• {condition}</li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Death Save & Other Info */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Death Save</CardTitle>
          </CardHeader>
          <CardContent>
            <span className="text-2xl font-bold text-text">{character.death_save ?? 0}</span>
          </CardContent>
        </Card>

        {(characterId || character.money !== undefined) && (
          <Card>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm">Eurodollars</CardTitle>
                {characterId && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 text-xs text-text-muted"
                    onClick={() => setAdjustOpen(true)}
                  >
                    Adjust
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent>
              <span className="text-2xl font-bold text-neon-green">
                {(characterId ? (balance ?? character.money ?? 0) : character.money ?? 0).toLocaleString()} eb
              </span>
            </CardContent>
          </Card>
        )}

        {character.lifepath && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Lifepath</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-text">{character.lifepath}</p>
            </CardContent>
          </Card>
        )}
      </div>

      {characterId && (
        <AdjustEBDialog characterId={characterId} open={adjustOpen} onOpenChange={setAdjustOpen} />
      )}
    </div>
  );
}

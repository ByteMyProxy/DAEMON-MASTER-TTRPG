import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import type { CyberpunkCharacter, CharacterCyberware } from '@shared/types/character';

interface CyberwareTabProps {
  character: CyberpunkCharacter;
}

function isCyberwareObject(item: string | CharacterCyberware): item is CharacterCyberware {
  return typeof item !== 'string';
}

export function CyberwareTab({ character }: CyberwareTabProps) {
  const cyberware = character.cyberware;

  if (!cyberware || cyberware.length === 0) {
    return (
      <div className="pt-4">
        <p className="text-sm text-text-muted">No cyberware installed</p>
      </div>
    );
  }

  // Calculate total humanity cost from object items
  const totalHumanityCost = cyberware.reduce((total, item) => {
    if (isCyberwareObject(item)) return total + item.humanity_cost;
    return total;
  }, 0);

  // Group object items by type (null-prototype object prevents prototype pollution)
  const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const grouped: Record<string, (string | CharacterCyberware)[]> = Object.create(null);
  for (const item of cyberware) {
    const type = isCyberwareObject(item) ? item.type : 'Other';
    if (PROTO_KEYS.has(type)) continue;
    if (!grouped[type]) grouped[type] = [];
    grouped[type].push(item);
  }
  const sortedTypes = Object.keys(grouped).sort();

  return (
    <div className="space-y-4 pt-4">
      {/* Humanity Summary */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Humanity</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex gap-6">
            <div>
              <span className="text-xs text-text-muted">Current</span>
              <p className="text-lg font-bold text-text">
                {character.humanity !== undefined ? character.humanity : 'Unknown'}
              </p>
            </div>
            <div>
              <span className="text-xs text-text-muted">Total Cost</span>
              <p className="text-lg font-bold text-danger">{totalHumanityCost}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Cyberware by Type */}
      {sortedTypes.map((type) => (
        <Card key={type}>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm capitalize">{type}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {grouped[type].map((item, i) => {
                if (!isCyberwareObject(item)) {
                  return (
                    <div key={i} className="text-sm text-text">{item}</div>
                  );
                }
                return (
                  <div key={i} className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="text-sm text-text">{item.name}</span>
                      <Badge variant={item.active ? 'active' : 'inactive'}>
                        {item.active ? 'Active' : 'Inactive'}
                      </Badge>
                    </div>
                    <span className="text-xs text-text-muted">HC: {item.humanity_cost}</span>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

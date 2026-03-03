import { useEffect } from 'react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { CyberpunkCharacter, CharacterWeapon } from '@shared/types/character';
import { useInventoryStore } from '@/state/inventoryStore';

interface GearTabProps {
  character: CyberpunkCharacter;
  characterId?: string;
}

function isWeaponObject(item: string | CharacterWeapon): item is CharacterWeapon {
  return typeof item !== 'string';
}

function normalizeArmor(armor: CyberpunkCharacter['armor']): {
  head: { current: number; max: number };
  body: { current: number; max: number };
} | null {
  if (!armor) return null;
  if ('head_sp' in armor) {
    return { head: armor.head_sp, body: armor.body_sp };
  }
  const flat = armor as { head?: number; body?: number };
  const headSp = flat.head ?? 0;
  const bodySp = flat.body ?? 0;
  return {
    head: { current: headSp, max: headSp },
    body: { current: bodySp, max: bodySp },
  };
}

export function GearTab({ character, characterId }: GearTabProps) {
  const weapons = character.weapons;
  const armor = normalizeArmor(character.armor);
  const gear = character.gear;
  const { balance, items: inventoryItems, fetchInventory, sellItem } = useInventoryStore();

  useEffect(() => {
    if (characterId) {
      fetchInventory(characterId);
    }
  }, [characterId, fetchInventory]);

  async function handleSell(inventoryId: string) {
    if (!characterId) return;
    await sellItem(characterId, inventoryId);
  }

  return (
    <div className="space-y-6 pt-4">
      {/* EB Balance badge (only when inventory is available) */}
      {characterId && balance !== null && (
        <div className="flex items-center gap-2">
          <span className="text-xs text-text-muted">Eurobucks</span>
          <Badge variant="default" className="font-mono text-neon-cyan bg-neon-cyan/10 border-neon-cyan/30">
            {balance}eb
          </Badge>
        </div>
      )}

      {/* Normalized Inventory (from DB) */}
      {characterId && inventoryItems.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Inventory</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-1">
              {inventoryItems.map((item) => (
                <div key={item.id} className="flex items-center justify-between text-sm py-1">
                  <div className="flex items-center gap-2">
                    <span className="text-text">{item.item_name}</span>
                    <Badge variant="default" className="text-xs">{item.item_category}</Badge>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-xs text-neon-cyan hover:text-neon-cyan/80"
                    onClick={() => handleSell(item.id)}
                  >
                    Sell ({item.purchase_price ?? 0}eb)
                  </Button>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Weapons Table */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Weapons</CardTitle>
        </CardHeader>
        <CardContent>
          {!weapons || weapons.length === 0 ? (
            <p className="text-sm text-text-muted">No weapons</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border/50 text-left">
                    <th className="pb-2 text-xs text-text-muted font-medium">Name</th>
                    <th className="pb-2 text-xs text-text-muted font-medium">Type</th>
                    <th className="pb-2 text-xs text-text-muted font-medium">Damage</th>
                    <th className="pb-2 text-xs text-text-muted font-medium">Ammo</th>
                    <th className="pb-2 text-xs text-text-muted font-medium">Equipped</th>
                  </tr>
                </thead>
                <tbody>
                  {weapons.map((item, i) => {
                    if (!isWeaponObject(item)) {
                      return (
                        <tr key={i} className="border-b border-border/30">
                          <td colSpan={5} className="py-2 text-text">{item}</td>
                        </tr>
                      );
                    }
                    return (
                      <tr key={i} className="border-b border-border/30">
                        <td className="py-2 text-text">{item.name}</td>
                        <td className="py-2"><Badge variant="default">{item.type}</Badge></td>
                        <td className="py-2 text-text font-mono">{item.damage}</td>
                        <td className="py-2 text-text">{item.ammo !== undefined ? item.ammo : '—'}</td>
                        <td className="py-2">{item.equipped ? '✓' : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Armor Display */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Armor</CardTitle>
        </CardHeader>
        <CardContent>
          {!armor ? (
            <p className="text-sm text-text-muted">No armor equipped</p>
          ) : (
            <div className="space-y-3">
              {(['head', 'body'] as const).map((location) => {
                const sp = armor[location];
                const pct = sp.max > 0 ? (sp.current / sp.max) * 100 : 0;
                return (
                  <div key={location} className="space-y-1">
                    <div className="flex justify-between text-sm">
                      <span className="text-text-muted capitalize">{location} SP</span>
                      <span className="text-text">{sp.current} / {sp.max}</span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-surface-elevated overflow-hidden">
                      <div
                        className="h-full rounded-full bg-neon-cyan transition-all"
                        style={{ width: `${Math.min(100, pct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* General Gear */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Gear</CardTitle>
        </CardHeader>
        <CardContent>
          {!gear || gear.length === 0 ? (
            <p className="text-sm text-text-muted">No gear</p>
          ) : (
            <ul className="space-y-1">
              {gear.map((item, i) => (
                <li key={i} className="text-sm text-text">• {item}</li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

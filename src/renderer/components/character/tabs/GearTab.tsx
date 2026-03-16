import { useEffect } from 'react';
import { Shield, ShieldOff, Package } from 'lucide-react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { CyberpunkCharacter, CharacterWeapon } from '@shared/types/character';
import { useInventoryStore, type InventoryItem } from '@/state/inventoryStore';

interface GearTabProps {
  character: CyberpunkCharacter;
  characterId?: string;
}

// ── Category presentation ──────────────────────────────────────────────────

const CATEGORY_STYLE: Record<string, { label: string; className: string }> = {
  weapon:    { label: 'Weapon',    className: 'text-danger   border-danger/40   bg-danger/10'   },
  armor:     { label: 'Armor',     className: 'text-warning  border-warning/40  bg-warning/10'  },
  cyberware: { label: 'Cyberware', className: 'text-neon-cyan border-neon-cyan/40 bg-neon-cyan/10' },
  programs:  { label: 'Program',   className: 'text-neon-green border-neon-green/40 bg-neon-green/10' },
  gear:      { label: 'Gear',      className: 'text-text-muted border-border    bg-surface-elevated' },
};

function CategoryBadge({ category }: { category: string }) {
  const style = CATEGORY_STYLE[category] ?? { label: category, className: 'text-text-muted border-border bg-surface-elevated' };
  return (
    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-sm border tracking-wide uppercase shrink-0 ${style.className}`}>
      {style.label}
    </span>
  );
}

// ── Inventory-driven view (DB source of truth) ─────────────────────────────

interface InventoryRowProps {
  item: InventoryItem;
  onEquip: (id: string, equipped: boolean) => void;
  onSell: (id: string) => void;
}

function InventoryRow({ item, onEquip, onSell }: InventoryRowProps) {
  const isEquipped = item.equipped === 1;
  return (
    <div className={`flex items-center gap-3 py-2 px-3 rounded-sm border transition-colors ${
      isEquipped
        ? 'border-neon-cyan/25 bg-neon-cyan/5'
        : 'border-border/50 bg-transparent'
    }`}>
      <CategoryBadge category={item.item_category} />
      <span className="flex-1 text-sm text-text truncate">{item.item_name}</span>
      <div className="flex items-center gap-1 shrink-0">
        <Button
          variant="ghost"
          size="sm"
          className={`h-7 w-7 p-0 transition-colors ${
            isEquipped
              ? 'text-neon-cyan hover:text-neon-cyan/70'
              : 'text-text-muted hover:text-neon-cyan'
          }`}
          title={isEquipped ? 'Unequip' : 'Equip'}
          onClick={() => onEquip(item.id, !isEquipped)}
        >
          {isEquipped ? <Shield className="w-3.5 h-3.5" /> : <ShieldOff className="w-3.5 h-3.5" />}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs text-text-muted hover:text-neon-cyan"
          onClick={() => onSell(item.id)}
        >
          {item.purchase_price != null ? `${item.purchase_price}eb` : 'Sell'}
        </Button>
      </div>
    </div>
  );
}

function SectionHeader({ icon, label, count, accent }: {
  icon: React.ReactNode;
  label: string;
  count: number;
  accent: string;
}) {
  return (
    <div className={`flex items-center gap-2 text-xs font-semibold tracking-widest uppercase mb-2 ${accent}`}>
      {icon}
      {label}
      <span className="ml-auto font-normal opacity-60">{count}</span>
    </div>
  );
}

// ── Legacy view helpers (for library characters without inventory) ──────────

function isWeaponObject(item: string | CharacterWeapon): item is CharacterWeapon {
  return typeof item !== 'string';
}

function normalizeArmor(armor: CyberpunkCharacter['armor']): {
  head: { current: number; max: number };
  body: { current: number; max: number };
} | null {
  if (!armor) return null;
  if ('head_sp' in armor) return { head: armor.head_sp, body: armor.body_sp };
  const flat = armor as { head?: number; body?: number };
  const h = flat.head ?? 0, b = flat.body ?? 0;
  return { head: { current: h, max: h }, body: { current: b, max: b } };
}

// ── Main component ─────────────────────────────────────────────────────────

export function GearTab({ character, characterId }: GearTabProps) {
  const { items: inventoryItems, fetchInventory, sellItem, setEquipped } = useInventoryStore();

  useEffect(() => {
    if (characterId) void fetchInventory(characterId);
  }, [characterId, fetchInventory]);

  async function handleEquip(inventoryId: string, equipped: boolean) {
    if (!characterId) return;
    await setEquipped(characterId, inventoryId, equipped);
  }

  async function handleSell(inventoryId: string) {
    if (!characterId) return;
    await sellItem(characterId, inventoryId);
  }

  // Use DB inventory when available
  if (characterId && inventoryItems.length > 0) {
    const equipped = inventoryItems.filter(i => i.equipped === 1);
    const bag      = inventoryItems.filter(i => i.equipped === 0);

    return (
      <div className="space-y-5 pt-4">
        {/* Equipped */}
        <Card>
          <CardContent className="pt-4 pb-3">
            <SectionHeader
              icon={<Shield className="w-3 h-3" />}
              label="Equipped"
              count={equipped.length}
              accent="text-neon-cyan"
            />
            {equipped.length === 0 ? (
              <p className="text-sm text-text-muted pl-1">Nothing equipped — use the toggle to equip items from your bag.</p>
            ) : (
              <div className="space-y-1.5">
                {equipped.map(item => (
                  <InventoryRow key={item.id} item={item} onEquip={handleEquip} onSell={handleSell} />
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Bag */}
        {bag.length > 0 && (
          <Card>
            <CardContent className="pt-4 pb-3">
              <SectionHeader
                icon={<Package className="w-3 h-3" />}
                label="Bag"
                count={bag.length}
                accent="text-text-muted"
              />
              <div className="space-y-1.5">
                {bag.map(item => (
                  <InventoryRow key={item.id} item={item} onEquip={handleEquip} onSell={handleSell} />
                ))}
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    );
  }

  // ── Legacy fallback for library-only characters ────────────────────────
  const weapons = character.weapons;
  const armor = normalizeArmor(character.armor);
  const gear = character.gear;

  return (
    <div className="space-y-6 pt-4">
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Weapons</CardTitle></CardHeader>
        <CardContent>
          {!weapons || weapons.length === 0 ? (
            <p className="text-sm text-text-muted">No weapons</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border/50 text-left">
                    {['Name', 'Type', 'Damage', 'Ammo', 'Eq'].map(h => (
                      <th key={h} className="pb-2 text-xs text-text-muted font-medium">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {weapons.map((item, i) => !isWeaponObject(item) ? (
                    <tr key={i} className="border-b border-border/30">
                      <td colSpan={5} className="py-2 text-text">{item}</td>
                    </tr>
                  ) : (
                    <tr key={i} className="border-b border-border/30">
                      <td className="py-2 text-text">{item.name}</td>
                      <td className="py-2"><Badge variant="default">{item.type}</Badge></td>
                      <td className="py-2 text-text font-mono">{item.damage}</td>
                      <td className="py-2 text-text">{item.ammo ?? '—'}</td>
                      <td className="py-2">{item.equipped ? '✓' : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Armor</CardTitle></CardHeader>
        <CardContent>
          {!armor ? <p className="text-sm text-text-muted">No armor equipped</p> : (
            <div className="space-y-3">
              {(['head', 'body'] as const).map(loc => {
                const sp = armor[loc];
                const pct = sp.max > 0 ? (sp.current / sp.max) * 100 : 0;
                return (
                  <div key={loc} className="space-y-1">
                    <div className="flex justify-between text-sm">
                      <span className="text-text-muted capitalize">{loc} SP</span>
                      <span className="text-text">{sp.current} / {sp.max}</span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-surface-elevated overflow-hidden">
                      <div className="h-full rounded-full bg-neon-cyan transition-all" style={{ width: `${Math.min(100, pct)}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Gear</CardTitle></CardHeader>
        <CardContent>
          {!gear || gear.length === 0 ? (
            <p className="text-sm text-text-muted">No gear</p>
          ) : (
            <ul className="space-y-1">
              {gear.map((item, i) => <li key={i} className="text-sm text-text">• {item}</li>)}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

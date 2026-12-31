import { npcRoleText } from '@shared/data/npcRole';
import type { NpcBlock, NpcTemplate } from '@shared/combat/statBlocks';

/** #634: what a stat block says besides STATs and Skills, as printed. */
export function BlockFacts({ block, who, unread = [] }: { block: NpcBlock; who?: Pick<NpcTemplate, 'role' | 'role_ability_rank'>; unread?: readonly string[] }) {
  const lines: [string, string][] = [
    ...(who?.role ? [['Role', npcRoleText({ role: who.role, role_ability_rank: who.role_ability_rank ?? null })] as [string, string]] : []),
    ['Armor', `${block.armor.name}: head SP ${block.armor.head}, body SP ${block.armor.body}${block.armor_penalty === undefined ? '' : `, ${block.armor_penalty} to REF, DEX and MOVE`}`],
    ...(block.shield_hp === undefined ? [] : [['Shield', `${block.shield_hp} HP`] as [string, string]]),
    ...(block.weapons.length === 0 ? [] : [['Weapons', block.weapons.map((w) => `${w.name} (${w.damage})`).join(', ')] as [string, string]]),
    ...(block.programs ? [['Programs', block.programs.join(', ')] as [string, string]] : []),
    ...(block.gear ? [['Gear', block.gear] as [string, string]] : []),
  ];
  return (
    <div className="space-y-1 text-xs text-text-muted" data-block-facts>
      <p className="font-mono text-neon-cyan">{block.hp} HP</p>
      {lines.map(([label, text]) => <p key={label}><span className="text-text-primary">{label}:</span> {text}</p>)}
      {unread.length > 0 && <p className="text-warning">Not used by the app: {unread.join(', ')}</p>}
    </div>
  );
}

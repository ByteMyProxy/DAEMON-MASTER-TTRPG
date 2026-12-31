import { useState } from 'react';
import { BlockFacts } from '@/components/npc/BlockFacts';
import { StatBlockPicker } from '@/components/npc/StatBlockPicker';
import { useTreaters } from '@/components/combat/TreaterPicker';
import { useStatBlocks } from '@/lib/statBlocks';
import { fromRecord } from '@shared/combat/statBlocks';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { NPC_DIALOG_SKILLS, QUALITY_LABELS, REPUTATION_LABEL, parseNpcDialog, type NpcDialogFields } from '@/pages/combatHelpers';
import { useCombatStore } from '@/state/combatStore';
import { COMBATANT_LIMITS } from '@shared/combat/combatants';
import { ARMOR_PENALTY_RANGE, WEAPON_QUALITIES } from '@shared/combat/derivedStats';
import { NPC_SHIELD_HP } from '@shared/combat/shield';

const EMPTY_NPC_DIALOG: NpcDialogFields = {
  name: '', hp: '', headSp: '0', bodySp: '0', ref: '', dex: '', body: '', evasion: '', will: '', move: '', concentration: '', autofire: '',
  weaponSkill: '', weaponSkillLevel: '', armorPenalty: '', rangedQuality: '', meleeQuality: '', shieldHp: '', cool: '', reputation: '',
};

const NPC_DIALOG_NUMBER_FIELDS: ReadonlyArray<{ key: keyof NpcDialogFields; label: string; placeholder: string }> = [
  { key: 'hp', label: `Max HP (${COMBATANT_LIMITS.hpMax[0]}–${COMBATANT_LIMITS.hpMax[1]})`, placeholder: '20' },
  { key: 'headSp', label: `Head SP (${COMBATANT_LIMITS.sp[0]}–${COMBATANT_LIMITS.sp[1]})`, placeholder: '0' },
  { key: 'bodySp', label: `Body SP (${COMBATANT_LIMITS.sp[0]}–${COMBATANT_LIMITS.sp[1]})`, placeholder: '11' },
  { key: 'ref', label: 'REF (1–20, needed for Initiative)', placeholder: '6' },
  { key: 'dex', label: 'DEX (1–20, blank = unknown)', placeholder: '6' },
  { key: 'body', label: 'BODY (1–20, blank = unknown)', placeholder: '6' },
  { key: 'evasion', label: 'Evasion (0–10, blank = none)', placeholder: '4' },
  { key: 'will', label: 'WILL (1–20, blank = unknown)', placeholder: '4' },
  { key: 'move', label: 'MOVE (1–20, blank = unknown)', placeholder: '5' },
  { key: 'concentration', label: 'Concentration (0–10, blank = none)', placeholder: '2' },
  { key: 'autofire', label: 'Autofire (0–10, blank = none)', placeholder: '4' },
  {
    key: 'armorPenalty',
    label: `Armor penalty (${ARMOR_PENALTY_RANGE[0]} to ${ARMOR_PENALTY_RANGE[1]}; only if REF/DEX above are not already lowered)`,
    placeholder: '0',
  },
  { key: 'cool', label: 'COOL (1–20, blank = unknown)', placeholder: '5' },
  { key: 'reputation', label: REPUTATION_LABEL, placeholder: '0' },
  { key: 'shieldHp', label: `Shield HP (${NPC_SHIELD_HP[0]}–${NPC_SHIELD_HP[1]}, blank = no shield)`, placeholder: '10' },
];

const NPC_DIALOG_QUALITY_FIELDS: ReadonlyArray<{ key: 'rangedQuality' | 'meleeQuality'; label: string }> = [
  { key: 'rangedQuality', label: 'Ranged weapon quality' },
  { key: 'meleeQuality', label: 'Melee weapon quality' },
];

const OWN = 'npc:';

/** #634: somebody from a stat block, or an NPC of the campaign who was made from one; the server looks the numbers up. */
function AddFromBlock({ campaignId }: { campaignId: string }) {
  const addFromBlock = useCombatStore((s) => s.addFromBlock);
  const { templates, availability, catalog } = useStatBlocks();
  const own = useTreaters(campaignId).filter((n) => n.stat_block);
  const [value, setValue] = useState('');
  const [name, setName] = useState('');
  const [said, setSaid] = useState<{ text: string; bad?: true } | null>(null);
  const [busy, setBusy] = useState(false);
  const npc = own.find((n) => `${OWN}${n.id}` === value);
  const block = templates.find((t) => t.name === value);
  const record = npc?.stat_block ? fromRecord(npc, catalog) : null;

  const add = async () => {
    if (!npc && !block) return;
    setBusy(true);
    const came = await addFromBlock(campaignId, npc ? { npc_id: npc.id } : { block: block!.name, ...(name.trim() ? { name: name.trim() } : {}) });
    setBusy(false);
    setSaid(came === null ? { text: 'The NPC was not added', bad: true } : { text: `${came} is in the fight` });
    if (came !== null) { setName(''); if (npc) setValue(''); }
  };

  return (
    <section className="space-y-2 border-b border-border pb-3" aria-label="From a stat block">
      <h3 className="text-sm text-text-primary">From a stat block</h3>
      <StatBlockPicker
        templates={templates} availability={availability} value={npc || block ? value : ''} none="Choose..."
        onChange={(v) => { setValue(v); setSaid(null); }}
        also={{ label: 'NPCs of this campaign', options: own.map((n) => ({ value: `${OWN}${n.id}`, label: n.name })) }}
      />
      {npc?.stat_block && <BlockFacts block={npc.stat_block} unread={record?.unread} />}
      {block && <BlockFacts block={block.keep} who={block} unread={block.unread} />}
      {block && <Input aria-label="Name in the fight" value={name} onChange={(e) => setName(e.target.value)} maxLength={COMBATANT_LIMITS.name} placeholder={`Name (blank: ${block.name}, numbered)`} />}
      <div className="flex items-center gap-3">
        <Button size="sm" onClick={() => { void add(); }} disabled={busy || (!npc && !block)}>Add to the fight</Button>
        {said && <p role={said.bad ? 'alert' : 'status'} className={said.bad ? 'text-danger text-sm' : 'text-sm text-text-muted'}>{said.text}</p>}
      </div>
    </section>
  );
}

/** Somebody the GM brings into the fight. */
export function AddNpc({ campaignId }: { campaignId: string }) {
  const addNpc = useCombatStore((s) => s.addNpc);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [fields, setFields] = useState<NpcDialogFields>(EMPTY_NPC_DIALOG);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const setField = (key: keyof NpcDialogFields, value: string) => setFields((f) => ({ ...f, [key]: value }));

  const resetDialog = () => { setFields(EMPTY_NPC_DIALOG); setDialogError(null); };

  const handleAddNpc = async () => {
    const parsed = parseNpcDialog(fields);
    if (!parsed.ok) { setDialogError(parsed.error); return; }
    setDialogError(null);
    setAdding(true);
    const ok = await addNpc(campaignId, parsed.input);
    setAdding(false);
    if (!ok) { setDialogError('The NPC was not added'); return; }
    resetDialog();
    setDialogOpen(false);
  };

  return (
    <Dialog open={dialogOpen} onOpenChange={(open) => { if (!open) resetDialog(); setDialogOpen(open); }}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">+ Add NPC</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add NPC Combatant</DialogTitle>
        </DialogHeader>
        <AddFromBlock campaignId={campaignId} />
        <div className="space-y-3">
          <div>
            <label className="text-sm text-muted-foreground" htmlFor="npc-name">Name *</label>
            <Input
              id="npc-name"
              value={fields.name}
              onChange={(e) => setField('name', e.target.value)}
              maxLength={COMBATANT_LIMITS.name}
              placeholder="NPC name"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            {NPC_DIALOG_NUMBER_FIELDS.map(({ key, label, placeholder }) => (
              <div key={key}>
                <label className="text-sm text-muted-foreground" htmlFor={`npc-${key}`}>{label}</label>
                <Input id={`npc-${key}`} value={fields[key]} onChange={(e) => setField(key, e.target.value)} placeholder={placeholder} />
              </div>
            ))}
            <div>
              <label className="text-sm text-muted-foreground" id="npc-weapon-skill-label">Weapon skill</label>
              <Select value={fields.weaponSkill || 'none'} onValueChange={(v) => setField('weaponSkill', v === 'none' ? '' : v)}>
                <SelectTrigger aria-labelledby="npc-weapon-skill-label">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  {NPC_DIALOG_SKILLS.map((name) => (
                    <SelectItem key={name} value={name}>{name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-sm text-muted-foreground" htmlFor="npc-weapon-skill-level">Skill level (0–10)</label>
              <Input
                id="npc-weapon-skill-level"
                value={fields.weaponSkillLevel}
                onChange={(e) => setField('weaponSkillLevel', e.target.value)}
                disabled={fields.weaponSkill === ''}
                placeholder="4"
              />
            </div>
            {NPC_DIALOG_QUALITY_FIELDS.map(({ key, label }) => (
              <div key={key}>
                <label className="text-sm text-muted-foreground" id={`npc-${key}-label`}>{label}</label>
                <Select value={fields[key] || 'standard'} onValueChange={(v) => setField(key, v)}>
                  <SelectTrigger aria-labelledby={`npc-${key}-label`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {WEAPON_QUALITIES.map((q) => (
                      <SelectItem key={q} value={q}>{QUALITY_LABELS[q]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
          {dialogError && <p className="text-danger text-sm" role="alert">{dialogError}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => { resetDialog(); setDialogOpen(false); }}>Cancel</Button>
          <Button onClick={() => { void handleAddNpc(); }} disabled={adding}>Add NPC</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

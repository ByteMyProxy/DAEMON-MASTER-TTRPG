import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { COMBATANT_LIMITS } from '@shared/combat/combatants';
import { GLASS_HP, type NewVehicle } from '@shared/combat/vehicleTarget';
import { VEHICLE_LIMITS } from '@shared/data/catalogGuards';
import { getVehicles } from '@shared/data/GameDataLoader';
import type { EncounterView } from '@shared/types/combat';

const OWN = 'own:';
const CATALOG = 'catalog:';
const OTHER = 'other';
const EMPTY = { name: '', sdp: '', sp: '', move: '', glass: '' };

/** A typed whole number inside the range; undefined: left empty, null: wrong. */
const whole = (text: string, [lo, hi]: readonly [number, number]): number | undefined | null => {
  const t = text.trim();
  if (t === '') return undefined;
  return /^\d{1,4}$/.test(t) && Number(t) >= lo && Number(t) <= hi ? Number(t) : null;
};
const range = ({ min, max }: { min: number; max: number }): readonly [number, number] => [min, max];

/** What is sent for the choice, or why it cannot be. Pure. */
export function vehicleRequest(choice: string, fields: typeof EMPTY): NewVehicle | string {
  if (choice.startsWith(OWN)) return { inventory_id: choice.slice(OWN.length) };
  const sp = whole(fields.sp, COMBATANT_LIMITS.sp);
  if (sp === null) return `SP must be a whole number from ${COMBATANT_LIMITS.sp[0]} to ${COMBATANT_LIMITS.sp[1]}`;
  const glass = whole(fields.glass, GLASS_HP);
  if (glass === null) return `The HP of the glass must be a whole number from ${GLASS_HP[0]} to ${GLASS_HP[1]}`;
  const armored = { ...(sp === undefined ? {} : { sp }), ...(glass === undefined ? {} : { glass }) };
  if (choice.startsWith(CATALOG)) return { catalog: choice.slice(CATALOG.length), ...armored };
  if (choice !== OTHER) return 'Choose a vehicle';
  const { sdp: s, combat_move: m } = VEHICLE_LIMITS;
  const [sdp, move] = [whole(fields.sdp, range(s)), whole(fields.move, range(m))];
  if (!fields.name.trim()) return 'It needs a name';
  if (sdp === null || sdp === undefined) return `SDP must be a whole number from ${s.min} to ${s.max}`;
  if (move === null) return `MOVE must be a whole number from ${m.min} to ${m.max}`;
  return { name: fields.name.trim(), sdp, ...armored, ...(move === undefined ? {} : { move }) };
}

/** #590: a vehicle joins the fight: the character's own, one of the catalog, or one the table describes. */
export function AddVehicle({ campaignId, encounter }: { campaignId: string; encounter: EncounterView | null }) {
  const addVehicle = useCombatStore((s) => s.addVehicle);
  const vehicles = useCombatStore((s) => (s.statusFor === campaignId ? s.status?.vehicles : undefined));
  useCatalogStore((s) => s.snapshotVersion); // read the catalog again after an import
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState('');
  const [fields, setFields] = useState(EMPTY);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const there = new Set(encounter?.combatants.map((c) => c.vehicle?.item));
  const own = (vehicles ?? []).filter((v) => !there.has(v.inventory_id));
  const catalog = getVehicles().filter((v) => v.sdp !== undefined);
  const reset = () => { setChoice(''); setFields(EMPTY); setError(''); };
  const field = (key: keyof typeof EMPTY, label: string, placeholder: string) => (
    <div>
      <label className="text-sm text-muted-foreground" htmlFor={`vehicle-${key}`}>{label}</label>
      <Input id={`vehicle-${key}`} value={fields[key]} maxLength={key === 'name' ? COMBATANT_LIMITS.name : 4} placeholder={placeholder} onChange={(e) => setFields((f) => ({ ...f, [key]: e.target.value }))} />
    </div>
  );
  const add = async () => {
    const wanted = vehicleRequest(choice, fields);
    if (typeof wanted === 'string') return setError(wanted);
    setError('');
    setBusy(true);
    const came = await addVehicle(campaignId, wanted);
    setBusy(false);
    if (came === null) return setError(useCombatStore.getState().error ?? 'The vehicle was not added');
    reset();
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={(on) => { if (!on) reset(); setOpen(on); }}>
      <DialogTrigger asChild><Button size="sm" variant="outline">+ Add vehicle</Button></DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto" aria-describedby={undefined}>
        <DialogHeader><DialogTitle>Add a vehicle</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <Select value={choice} onValueChange={(v) => { setChoice(v); setError(''); }}>
            <SelectTrigger aria-label="Vehicle"><SelectValue placeholder="Choose..." /></SelectTrigger>
            <SelectContent>
              {own.map((v) => <SelectItem key={v.inventory_id} value={`${OWN}${v.inventory_id}`}>{v.name} (yours, SDP {v.sdp.current}/{v.sdp.max})</SelectItem>)}
              {catalog.map((v) => <SelectItem key={v.name} value={`${CATALOG}${v.name}`}>{v.name} (SDP {v.sdp})</SelectItem>)}
              <SelectItem value={OTHER}>Something else</SelectItem>
            </SelectContent>
          </Select>
          {choice === OTHER && field('name', 'Name', 'Delivery van')}
          {(choice === OTHER || choice.startsWith(CATALOG)) && (
            <div className="grid grid-cols-2 items-end gap-2">
              {choice === OTHER && field('sdp', 'SDP', 'needed')}
              {field('sp', 'SP (blank = 0)', '0')}
              {choice === OTHER && field('move', 'MOVE (blank = unknown)', '')}
              {field('glass', 'Bulletproof glass, HP per window (blank = none)', '')}
            </div>
          )}
          <p className="text-xs text-muted-foreground">It has no Turn of its own. Say in its details who sits in it already; getting in later is an Action.</p>
          {error && <p className="text-danger text-sm" role="alert">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => { reset(); setOpen(false); }}>Cancel</Button>
          <Button onClick={() => void add()} disabled={busy || choice === ''}>Add to the fight</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

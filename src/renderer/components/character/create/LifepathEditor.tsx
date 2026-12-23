import { useMemo } from 'react';
import { Dices } from 'lucide-react';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  LIFEPATH_LIMITS, LIFEPATH_SECTIONS, isRoleTable, lifepathKey, lifepathSection, WRONGED_TABLE,
  type LifepathRecord, type LifepathResult,
} from '@shared/data/lifepath';
import { branchOf, lifepathQuestions, type LifepathBranch } from '@shared/data/lifepathBranches';
import type { CyberpunkRole } from '@shared/types/character';
import { secureRandomInt } from './diceUtils';
import {
  chooseOn, EMPTY_LIFEPATH, lifepathTables, rollBranch, rollCount, rollMissing, rollOn, rollResultDice, rowOf, withBranch, withCount, withEntry, withoutEntry,
  type LifepathTable,
} from './lifepathRoller';
import { useWizardCatalog } from './useWizardCatalog';
import { catalogAvailability } from './wizardCatalog';

const SELECT = 'h-9 w-full min-w-0 rounded-none border border-border bg-void px-2 text-sm text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neon-cyan disabled:cursor-not-allowed disabled:opacity-50';
const WRITE = '#write';
const SAVED = '#saved';

interface FieldProps {
  table: string;
  label: string;
  n?: number;
  /** Who the field is about, for screen readers ("Enemy 1"). */
  person?: string;
  source?: LifepathTable;
  entry?: LifepathResult;
  role?: CyberpunkRole;
  onSet: (entry: LifepathResult) => void;
  onClear: () => void;
}

/** One table: roll it, choose a result or write one. */
function LifepathField({ table, label, n, person, source, entry, role, onSet, onClear }: FieldProps) {
  const name = person ? `${person}: ${label}` : label;
  const row = rowOf(source, entry);
  const value = !entry ? '' : entry.how === 'written' ? WRITE : row ? String(row.roll_min) : SAVED;
  const choose = (v: string) => {
    if (v === '') onClear();
    else if (v === WRITE) {
      onSet({
        table, label, ...(role && { role }), ...(n !== undefined && { n }), result: entry?.result ?? '', how: 'written',
        ...(entry?.wronged && { wronged: entry.wronged }),
      });
    } else {
      const picked = source?.rows.find((r) => String(r.roll_min) === v);
      if (source && picked) onSet(chooseOn(source, picked, n, secureRandomInt));
    }
  };
  return (
    <div className="space-y-1">
      <p className="text-xs text-text-muted">{label}</p>
      <div className="flex gap-2">
        <select aria-label={name} className={SELECT} value={value} onChange={(e) => choose(e.target.value)}>
          <option value="">Not decided</option>
          {value === SAVED && <option value={SAVED}>{entry?.result}</option>}
          {source?.rows.map((r) => <option key={r.roll_min} value={r.roll_min}>{r.result}</option>)}
          <option value={WRITE}>Write your own</option>
        </select>
        {source && (
          <Button type="button" variant="outline" size="sm" className="shrink-0" aria-label={`${entry ? 'Re-roll' : 'Roll'} ${name}`} onClick={() => onSet(rollOn(source, n, secureRandomInt))}>
            <Dices className="mr-1 h-4 w-4" aria-hidden />
            {entry ? 'Re-roll' : 'Roll'}
          </Button>
        )}
      </div>
      {entry?.how === 'written' && (
        <Input
          aria-label={`${name}, your own words`} placeholder="Your own words" maxLength={LIFEPATH_LIMITS.text}
          value={entry.result} onChange={(e) => onSet({ ...entry, result: e.target.value })}
        />
      )}
      {entry && (entry.roll !== undefined || entry.detail || entry.dice) && (
        <p className="flex flex-wrap items-center gap-x-3 text-xs text-text-muted">
          {entry.roll !== undefined && <span>Rolled {entry.roll}</span>}
          {entry.detail && <span>{entry.detail}</span>}
          {entry.dice?.map((d, i) => <span key={i} className="text-neon-cyan">{d.dice} = {d.total}</span>)}
          {entry.dice && (
            <button
              type="button" className="underline hover:text-text" aria-label={`Re-roll the dice of ${name}`}
              onClick={() => onSet({ ...entry, dice: rollResultDice(entry.result, secureRandomInt) })}
            >
              Re-roll dice
            </button>
          )}
        </p>
      )}
    </div>
  );
}

/** A question of the role lifepath (#491): its answer decides which of the role's tables apply. */
function BranchField({ branch, record, onChange }: { branch: LifepathBranch; record: LifepathRecord; onChange: (record: LifepathRecord) => void }) {
  const answer = record.branches?.[branch.id];
  return (
    <div className="space-y-1">
      <p className="text-xs text-text-muted">{branch.question}</p>
      <div className="flex gap-2">
        <select aria-label={branch.question} className={SELECT} value={answer ?? ''} onChange={(e) => onChange(withBranch(record, branch.id, e.target.value))}>
          {answer === undefined && <option value="" disabled>Not decided</option>}
          {branch.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
        <Button type="button" variant="outline" size="sm" className="shrink-0" aria-label={`${answer === undefined ? 'Roll' : 'Re-roll'} ${branch.question}`} onClick={() => onChange(rollBranch(record, branch, secureRandomInt))}>
          <Dices className="mr-1 h-4 w-4" aria-hidden />
          {answer === undefined ? 'Roll' : 'Re-roll'}
        </Button>
      </div>
    </div>
  );
}

interface LifepathEditorProps {
  record: LifepathRecord | undefined;
  role: CyberpunkRole | undefined;
  disabled?: boolean;
  onChange: (record: LifepathRecord) => void;
}

/** #490 (Core PDF p.45-70): every lifepath table on its own, for the wizard and the sheet. */
export function LifepathEditor({ record = EMPTY_LIFEPATH, role, disabled = false, onChange }: LifepathEditorProps) {
  const { catalog, status, snapshotVersion } = useWizardCatalog();
  const tables = useMemo(() => lifepathTables(catalog.lifepath, role), [catalog.lifepath, role]);

  const field = (table: string, label: string, n?: number, person?: string) => {
    const entry = record.entries.find((e) => e.table === table && e.n === n);
    const source = tables.find((t) => t.table === table);
    return (
      <LifepathField
        key={lifepathKey({ table, n })} table={table} label={label} n={n} person={person} source={source} entry={entry}
        role={isRoleTable(table) ? entry?.role ?? source?.role : undefined}
        onSet={(e) => onChange(withEntry(record, e))}
        onClear={() => onChange(withoutEntry(record, lifepathKey({ table, n })))}
      />
    );
  };

  return (
    <fieldset disabled={disabled} className="space-y-4" aria-label="Lifepath">
      {tables.length === 0 && (
        <CatalogNotice availability={catalogAvailability(status, snapshotVersion, catalog.lifepath)} label="lifepath tables" />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={tables.length === 0} onClick={() => onChange(rollMissing(record, tables, secureRandomInt))}>
          Roll what is not decided
        </Button>
        <p className="text-xs text-text-muted">Roll or choose each one (Core PDF p.45). What you already have stays.</p>
      </div>
      {LIFEPATH_SECTIONS.map((s) => {
        // The catalog's tables of this section, then stored results whose table it no longer has.
        const own = new Map<string, string>();
        for (const t of [...tables, ...record.entries]) {
          if (lifepathSection(t.table) !== s || own.has(t.table)) continue;
          // A table waits for the answer to its question, unless it already has a result.
          const branch = branchOf(t.role, t.table, record.branches);
          if (branch === 'on' || (branch === 'open' && record.entries.some((e) => e.table === t.table))) own.set(t.table, t.label);
        }
        const questions = tables.some((t) => t.role && lifepathSection(t.table) === s) ? lifepathQuestions(role, record.branches) : [];
        const names = s.tables.length > 0 ? s.tables.filter((t) => own.has(t)) : [...own.keys()];
        const count = s.group && record.counts?.[s.group];
        if (names.length === 0 && !count && questions.length === 0) return null;
        return (
          <section key={s.id} aria-label={s.label} className="space-y-2 border-t border-border pt-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-neon-cyan">{s.label}</h4>
            {questions.length > 0 && (
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">{questions.map((b) => <BranchField key={b.id} branch={b} record={record} onChange={onChange} />)}</div>
            )}
            {!s.group && <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">{names.map((t) => field(t, own.get(t)!))}</div>}
            {s.group && (
              <>
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-2 text-xs text-text-muted">
                    How many
                    <select
                      aria-label={`${s.label}: how many`} className={`${SELECT} w-28`} value={count?.count ?? ''}
                      onChange={(e) => onChange(withCount(record, s.group!, Number(e.target.value)))}
                    >
                      {!count && <option value="" disabled>?</option>}
                      {Array.from({ length: LIFEPATH_LIMITS.group + 1 }, (_, i) => <option key={i} value={i}>{i}</option>)}
                    </select>
                  </label>
                  <Button type="button" variant="outline" size="sm" aria-label={`Roll how many: ${s.label}`} onClick={() => onChange(rollCount(record, s.group!, secureRandomInt))}>
                    <Dices className="mr-1 h-4 w-4" aria-hidden />
                    1d10 - 7
                  </Button>
                  {count?.roll !== undefined && <span className="text-xs text-text-muted">Rolled {count.roll}</span>}
                </div>
                {Array.from({ length: count?.count ?? 0 }, (_, i) => i + 1).map((n) => {
                  const person = `${s.one} ${n}`;
                  const cause = record.entries.find((e) => e.table === WRONGED_TABLE && e.n === n);
                  return (
                    <div key={n} role="group" aria-label={person} className="space-y-2 border-l-2 border-border pl-3">
                      <p className="text-xs font-semibold text-text">{person}</p>
                      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">{names.map((t) => field(t, own.get(t)!, n, person))}</div>
                      {s.group === 'enemies' && cause && (
                        <label className="block space-y-1 text-xs text-text-muted">
                          <span>Who was wronged?</span>
                          <select
                            aria-label={`${person}: who was wronged?`} className={SELECT} value={cause.wronged ?? ''}
                            onChange={(e) => onChange(withEntry(record, { ...cause, wronged: e.target.value as 'you' | 'them' }))}
                          >
                            <option value="" disabled>You decide</option>
                            <option value="you">You were wronged</option>
                            <option value="them">They were wronged</option>
                          </select>
                        </label>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </section>
        );
      })}
    </fieldset>
  );
}

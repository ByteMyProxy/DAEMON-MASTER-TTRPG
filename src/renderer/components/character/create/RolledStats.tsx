import { useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Dices } from 'lucide-react';
import { CHARACTER_STATS } from '@shared/data/catalogGuards';
import {
  CREATION_METHODS, guidedTemplates, statRollCount, statsFromRolls, type GuidedMethod,
} from '@shared/data/creationMethods';
import { ComplianceBadge } from './ComplianceBadge';
import { useWizardCatalog } from './useWizardCatalog';
import { rollD10s } from './diceUtils';
import type { StepProps } from './WizardShell';

/** #484: the STATs of a guided method, rolled once on the role's template. No point buy and no edits. */
export function RolledStats({ state, dispatch, warnings, method }: StepProps & { method: GuidedMethod }) {
  const { catalog } = useWizardCatalog();
  const result = useRef<HTMLSpanElement>(null);
  const role = state.character.role;
  const table = guidedTemplates(catalog.roleTemplates, role).stats;
  const rolls = state.statRolls?.[method];
  const rolled = table && rolls ? statsFromRolls(table, method, rolls) : undefined;
  // An import can replace the template after the roll: the same rolls are then read again.
  const stale = rolled !== undefined && CHARACTER_STATS.some((s) => state.character.stats?.[s] !== rolled[s]);
  const label = CREATION_METHODS.find((m) => m.id === method)!.label;

  if (!role) return <p className="text-text-muted">Pick a role in Basics first: the STATs are rolled on its template.</p>;
  if (!table) {
    return (
      <p role="status" className="text-warning">
        The catalog has no STAT template for {role}. Re-extract the Core Rulebook in Sourcebooks, or use the Complete Package.
      </p>
    );
  }

  /** The roll (1-10) that gave a STAT, undefined before rolling. */
  const rollOf = (column: number): number | undefined => (rolled ? rolls![method === 'streetrat' ? 0 : column] : undefined);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-xl font-bold text-text">{label} STATs: {role}</h3>
        <ComplianceBadge warnings={warnings} field="stats" />
        {(!rolled || stale) && (
          <Button variant="outline" onClick={() => {
            dispatch({ type: 'ROLL_STATS', rolls: rollD10s(statRollCount(method)) });
            result.current?.focus(); // the button goes away once rolled
          }}>
            <Dices className="w-4 h-4 mr-1" />
            {stale ? 'Read the template again' : method === 'streetrat' ? 'Roll 1d10' : 'Roll 1d10 per STAT'}
          </Button>
        )}
        <span ref={result} role="status" tabIndex={-1} className="font-mono text-neon-green">
          {rolled && `Rolled ${rolls!.join(', ')}`}
        </span>
      </div>
      <p className="text-xs text-text-muted">
        {method === 'streetrat'
          ? 'One roll copies a whole row; the numbers stay as they are (Core PDF p.74).'
          : 'Each STAT gets its own roll on this table; the numbers stay as they are (Core PDF p.78).'}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-center font-mono text-sm">
          <thead>
            <tr className="text-text-muted">
              <th scope="col" className="px-2 py-1">Roll</th>
              {CHARACTER_STATS.map((s) => <th key={s} scope="col" className="px-2 py-1">{s}</th>)}
            </tr>
          </thead>
          <tbody>
            {table.map((row, i) => (
              <tr key={i} className="border-t border-border">
                <th scope="row" className="px-2 py-1 text-text-muted">{i + 1}</th>
                {CHARACTER_STATS.map((s, column) => (
                  <td
                    key={s}
                    data-rolled={rollOf(column) === i + 1 || undefined}
                    className={`px-2 py-1 ${rollOf(column) === i + 1 ? 'bg-neon-cyan/20 font-bold text-neon-cyan' : 'text-text'}`}
                  >
                    {row[s]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {rolled && (
            <tfoot>
              <tr className="border-t-2 border-neon-cyan font-bold text-neon-cyan">
                <th scope="row" className="px-2 py-1">STAT</th>
                {CHARACTER_STATS.map((s) => <td key={s} data-stat={s} className="px-2 py-1">{rolled[s]}</td>)}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

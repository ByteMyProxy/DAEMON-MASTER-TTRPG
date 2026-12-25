import { Fragment, useMemo, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CREATION_METHODS, guidedTemplates, type GuidedMethod } from '@shared/data/creationMethods';
import {
  BASIC_SKILLS, CREATION_BASIC_SKILL_MIN, CREATION_MAX_SKILL_LEVEL, CREATION_SKILL_POINTS,
} from '@shared/data/creationRules';
import { freeLanguageName } from '@shared/data/culturalOrigin';
import { isSpecialisationBase, parseSpecialised, specialisationPrompt } from '@shared/rules/improvement';
import { ComplianceBadge } from './ComplianceBadge';
import { creationEmp, skillCreationCost } from './compliance';
import { useWizardCatalog } from './useWizardCatalog';
import { getSkillCostMultiplier, guidedSkills } from './wizardState';
import { useSkillText } from '../skillText';
import type { StepProps } from './WizardShell';

const BASIC = new Set(BASIC_SKILLS.map((s) => s.name));

/** #485: the skills of a guided method: the role's list, read-only for a Streetrat, bought with points by an Edgerunner. */
export function GuidedSkills({ state, dispatch, warnings, method }: StepProps & { method: GuidedMethod }) {
  const { catalog, snapshotVersion } = useWizardCatalog();
  const about = useSkillText(catalog.skills);
  const role = state.character.role;
  const template = guidedTemplates(catalog.roleTemplates, role).skills;
  const skills = state.character.skills ?? [];
  const free = freeLanguageName(state.character);
  const listed = useMemo(() => guidedSkills(state, true), [state, snapshotVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const label = CREATION_METHODS.find((m) => m.id === method)!.label;

  if (!role) return <p className="text-text-muted">Pick a role in Basics first: the skills come from its template.</p>;
  if (!template || !listed) {
    return (
      <p role="status" className="text-warning">
        {template ? `The catalog does not list every skill of the ${role} template.` : `The catalog has no skill template for ${role}.`}
        {' '}Re-extract the Core Rulebook in Sourcebooks, or use the Complete Package.
      </p>
    );
  }

  // An import can replace the list after it was read.
  const stale = listed.length !== skills.length || listed.some((s, i) => s.name !== skills[i].name || s.level !== skills[i].level);
  const bought = skills.filter((s) => s.name !== free);
  const left = CREATION_SKILL_POINTS - skillCreationCost(bought, free);
  // By name, not by position: the shown skills can be older than the template.
  const chooseOneBase = (name: string): string | undefined => {
    if (name === free || (!isSpecialisationBase(name) && template.some((t) => t.name === name))) return undefined;
    const base = parseSpecialised(name)?.base ?? name;
    return isSpecialisationBase(base) && template.some((t) => t.name === base) ? base : undefined;
  };
  const statOf = (stat: string): number =>
    stat === 'EMP' ? creationEmp(state.character) : (state.character.stats as unknown as Record<string, number> | undefined)?.[stat] ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-xl font-bold text-text">{label} skills: {role}</h3>
        {method === 'edgerunner' && (
          <span role="status" className="text-sm text-text-muted">
            Points Remaining:{' '}
            <span className={`font-bold ${left === 0 ? 'text-neon-green' : left > 0 ? 'text-neon-cyan' : 'text-danger'}`}>
              {left} / {CREATION_SKILL_POINTS}
            </span>
          </span>
        )}
        <ComplianceBadge warnings={warnings} field="skills" />
        {stale && (
          <Button variant="outline" onClick={() => dispatch({ type: 'READ_SKILL_TEMPLATE' })}>Read the template again</Button>
        )}
      </div>
      <p className="text-xs text-text-muted">
        {method === 'streetrat'
          ? 'Your role sets every skill and its level (Core PDF p.87).'
          : `Your role sets the skills, you set the levels: ${CREATION_BASIC_SKILL_MIN} to ${CREATION_MAX_SKILL_LEVEL} each (Core PDF p.89).`}
        {' '}The Cultural Origin language is free and extra.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-xs text-text-muted">
              <th scope="col" className="px-2 py-1 text-left">Skill</th>
              <th scope="col" className="px-2 py-1">Lvl</th>
              <th scope="col" className="px-2 py-1" title="Stat + Skill Level">Total</th>
              <th scope="col" className="px-2 py-1">Stat</th>
              {method === 'edgerunner' && <th scope="col" className="px-2 py-1"><span className="sr-only">Change level</span></th>}
            </tr>
          </thead>
          <tbody>
            {skills.map((skill) => {
              const base = chooseOneBase(skill.name);
              const multiplier = getSkillCostMultiplier(skill.name);
              const fixed = skill.name === free;
              const panel = about.panel(base ?? skill.name);
              return (
                <Fragment key={base ?? skill.name}>
                <tr data-skill={base ?? skill.name} className="border-t border-border text-center">
                  <th scope="row" className="px-2 py-1 text-left font-normal">
                    <span className="flex flex-wrap items-center gap-2">
                      {base ?? skill.name}
                      {about.button(base ?? skill.name)}
                      {base && <ChooseOne base={base} name={skill.name} dispatch={dispatch} />}
                      {BASIC.has(skill.name) && <Badge variant="outline" className="text-xs">Basic</Badge>}
                      {fixed && <Badge variant="outline" className="text-xs text-neon-green border-neon-green/50">Free</Badge>}
                      {method === 'edgerunner' && multiplier === 2 && (
                        <Badge variant="outline" className="text-xs text-warning border-warning/50">2 points per level</Badge>
                      )}
                    </span>
                  </th>
                  <td className="px-2 py-1 font-bold text-neon-cyan">{skill.level}</td>
                  <td className="px-2 py-1 font-semibold">{statOf(skill.stat) + skill.level}</td>
                  <td className="px-2 py-1 text-xs text-text-muted">{skill.stat}</td>
                  {method === 'edgerunner' && (
                    <td className="px-2 py-1 whitespace-nowrap">
                      {!fixed && ([-1, 1] as const).map((delta) => (
                        <Button
                          key={delta} variant="ghost" size="sm" className="h-7 w-7 p-0"
                          aria-label={`${delta > 0 ? 'Raise' : 'Lower'} ${base ?? skill.name}`}
                          disabled={delta > 0 ? skill.level >= CREATION_MAX_SKILL_LEVEL || left < multiplier : skill.level <= CREATION_BASIC_SKILL_MIN}
                          onClick={() => dispatch({ type: 'SET_SKILL', name: skill.name, level: skill.level + delta, stat: skill.stat })}
                        >
                          {delta > 0 ? <Plus className="w-3 h-3" /> : <Minus className="w-3 h-3" />}
                        </Button>
                      ))}
                    </td>
                  )}
                </tr>
                {panel && <tr><td colSpan={method === 'edgerunner' ? 5 : 4} className="px-2 pb-2">{panel}</td></tr>}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** The name of a choose-one skill (`Science`): kept as typed, stored once it is usable. */
function ChooseOne({ base, name, dispatch }: { base: string; name: string; dispatch: StepProps['dispatch'] }) {
  const stored = parseSpecialised(name)?.spec ?? '';
  const [draft, setDraft] = useState(stored);
  const open = stored === '';
  return (
    <>
      <Input
        value={draft}
        maxLength={60}
        aria-label={`Which ${base}?`}
        aria-invalid={open}
        placeholder={specialisationPrompt(base)}
        className="h-7 w-48"
        onChange={(e) => {
          setDraft(e.target.value);
          dispatch({ type: 'NAME_SKILL', base, specialisation: e.target.value });
        }}
      />
      {open && (
        <span className="text-xs text-warning">
          {draft.trim() ? 'Letters, numbers, spaces, - and \' only' : 'Choose one'}
        </span>
      )}
    </>
  );
}

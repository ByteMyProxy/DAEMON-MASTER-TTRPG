import { useState, useMemo, useEffect } from 'react';
import { ChevronDown, ChevronRight, Search, Minus, Plus, Lock, Unlock, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { LockToggle } from './LockToggle';
import { ComplianceBadge } from './ComplianceBadge';
import {
  isFieldLocked,
  BASIC_SKILL_NAMES,
  CULTURAL_LANGUAGE,
  CREATION_MAX_SKILL_LEVEL,
  getSkillCostMultiplier,
  nextSkillLevel,
  removableSpecialty,
  specialtyRoom,
} from './wizardState';
import { freeLanguageName } from '@shared/data/culturalOrigin';
import { creationSkillFloor } from '@shared/data/creationRules';
import { SKILL_POINTS_TOTAL, creationEmp, skillCreationCost } from './compliance';
import { mergeSkills, needsFullSkillList } from './mergeSkills';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { useWizardCatalog } from './useWizardCatalog';
import { catalogAvailability } from './wizardCatalog';
import {
  SPECIALISATION_BASES, buildSpecialisedName, characterSkillName, isSpecialisationBase, normSkillName, parseSpecialised, specialisationPrompt,
} from '@shared/rules/improvement';
import type { StepProps } from './WizardShell';
import type { CharacterSkill } from '@shared/types/character';
import type { Skill } from '@shared/types/gamedata';

const CATEGORY_LABELS: Record<string, string> = {
  awareness: 'Awareness',
  body: 'Body',
  control: 'Control',
  education: 'Education',
  fighting: 'Fighting',
  performance: 'Performance',
  ranged_weapon: 'Ranged Weapon',
  social: 'Social',
  technique: 'Technique',
};

// --- Search dorking ---

interface SearchFilter {
  type: 'text' | 'group' | 'stat' | 'lvl';
  value: string;
  negated: boolean;
}

function parseSearchTokens(term: string): SearchFilter[] {
  if (!term.trim()) return [];
  const tokens = term.trim().split(/\s+/);
  const filters: SearchFilter[] = [];

  for (const token of tokens) {
    let negated = false;
    let t = token;

    if (t.startsWith('!')) {
      negated = true;
      t = t.slice(1);
      if (!t) continue;
    }

    const lower = t.toLowerCase();

    if (lower.startsWith('group:') || lower.startsWith('g:')) {
      const val = lower.slice(lower.indexOf(':') + 1);
      if (val) filters.push({ type: 'group', value: val, negated });
    } else if (lower.startsWith('stat:') || lower.startsWith('s:')) {
      const val = lower.slice(lower.indexOf(':') + 1);
      if (val) filters.push({ type: 'stat', value: val, negated });
    } else if (lower.startsWith('lvl:') || lower.startsWith('l:')) {
      const val = lower.slice(lower.indexOf(':') + 1);
      // Support comparison operators: lvl:>3, l:<2, l:=4, l:3 (defaults to =)
      const opMatch = val.match(/^([<>=]?)(\d+)$/);
      if (opMatch) {
        const op = opMatch[1] || '=';
        filters.push({ type: 'lvl', value: `${op}${opMatch[2]}`, negated });
      }
    } else if (negated && !isNaN(Number(lower))) {
      // Shorthand: !0 = !lvl:=0
      filters.push({ type: 'lvl', value: `=${lower}`, negated: true });
    } else {
      filters.push({ type: 'text', value: lower, negated });
    }
  }

  return filters;
}

/** Apply a filter group: positive filters OR'd, negative filters AND'd */
function applyFilterGroup(filters: SearchFilter[], matchFn: (f: SearchFilter) => boolean): boolean {
  if (filters.length === 0) return true;
  const pos = filters.filter((f) => !f.negated);
  const neg = filters.filter((f) => f.negated);
  if (pos.length > 0 && !pos.some(matchFn)) return false;
  if (neg.some(matchFn)) return false;
  return true;
}

/** The row of a skill learned per specialty that only adds specialties. */
const isAddRow = (skill: CharacterSkill): boolean => skill.level === 0 && isSpecialisationBase(skill.name);

/** #496: the specialties of a skill together, at the place of the first, their add row last. */
function besideTheirBase(skills: CharacterSkill[]): CharacterSkill[] {
  const families = new Map<string, CharacterSkill[]>();
  for (const s of skills) {
    const key = normSkillName(parseSpecialised(s.name)?.base ?? s.name);
    families.set(key, [...(families.get(key) ?? []), s]);
  }
  return [...families.values()].flatMap((f) => [...f.filter((s) => !isAddRow(s)), ...f.filter(isAddRow)]);
}

export function StepSkills({ state, dispatch, warnings }: StepProps) {
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(
    new Set(Object.keys(CATEGORY_LABELS))
  );
  const [searchTerm, setSearchTerm] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  // Shared catalog snapshot; catalog.skills changes identity on every new snapshot (import without reload).
  const { catalog, status, snapshotVersion } = useWizardCatalog();
  const catalogSkills = catalog.skills;
  const freeLanguage = freeLanguageName(state.character);

  // Build skill description lookup from JSON
  const skillDescriptions = useMemo(() => {
    const allSkills = catalogSkills;
    const map = new Map<string, string>();
    allSkills.forEach((s) => {
      map.set(s.name, s.description);
      const mappedName = characterSkillName(s.name);
      if (mappedName !== s.name) map.set(mappedName, s.description);
    });
    return map;
  }, [catalogSkills]);

  // Merge state skills with all catalog skills (core first, deduped, capped)
  const mergedSkills = useMemo(
    () => mergeSkills(catalogSkills, state.character.skills || []),
    [catalogSkills, state.character.skills]
  );

  // Load the full catalog skill list once while only the basics + cultural language exist.
  // The length check stops a re-dispatch loop when the catalog adds nothing (e.g. empty catalog).
  useEffect(() => {
    const skills = state.character.skills || [];
    if (needsFullSkillList(skills, freeLanguage) && mergedSkills.length > skills.length) {
      dispatch({ type: 'SET_FIELD', field: 'skills', value: mergedSkills });
    }
  }, [state.character.skills, mergedSkills, freeLanguage, dispatch]);

  // Group skills by category
  const groupedSkills = useMemo(() => {
    const allSkills = catalogSkills;
    const categoryMap = new Map<string, Skill>();

    allSkills.forEach((skill) => {
      categoryMap.set(skill.name, skill);
      const mappedName = characterSkillName(skill.name);
      if (mappedName !== skill.name) {
        categoryMap.set(mappedName, skill);
      }
    });

    // F1: null-prototype map — catalog strings are used as keys
    const groups = Object.create(null) as Record<string, CharacterSkill[]>;

    // #496: every skill learned per specialty has one row to add a specialty; Language and Local Expert show in the
    // catalog list as their Basic Skill, so theirs is added here.
    const held = new Set(mergedSkills.map((s) => normSkillName(s.name)));
    const adders = SPECIALISATION_BASES.flatMap((base): CharacterSkill[] => {
      const row = catalogSkills.find((s) => normSkillName(s.name) === normSkillName(base));
      return row && !held.has(normSkillName(base)) ? [{ name: row.name, level: 0, stat: row.stat }] : [];
    });

    [...mergedSkills, ...adders].forEach((charSkill) => {
      const jsonSkill = categoryMap.get(charSkill.name) ?? categoryMap.get(parseSpecialised(charSkill.name)?.base ?? '');
      const category = jsonSkill?.category || 'education';

      if (!groups[category]) {
        groups[category] = [];
      }
      groups[category].push(charSkill);
    });

    for (const category of Object.keys(groups)) groups[category] = besideTheirBase(groups[category]);
    return groups;
  }, [catalogSkills, mergedSkills]);

  // Auto-collapse groups where all skills are locked
  useEffect(() => {
    setExpandedCategories((prev) => {
      const next = new Set(prev);
      let changed = false;
      for (const [category, skills] of Object.entries(groupedSkills)) {
        const allLocked = skills.every((s) => isFieldLocked(state, s.name));
        if (allLocked && next.has(category)) {
          next.delete(category);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [state.locks, groupedSkills]);

  // Parse search into structured filters
  const searchFilters = useMemo(() => parseSearchTokens(searchTerm), [searchTerm]);

  // Filter by search operators
  const filteredGroups = useMemo(() => {
    if (searchFilters.length === 0) return groupedSkills;

    const groupF = searchFilters.filter((f) => f.type === 'group');
    const textF = searchFilters.filter((f) => f.type === 'text');
    const statF = searchFilters.filter((f) => f.type === 'stat');
    const lvlF = searchFilters.filter((f) => f.type === 'lvl');

    const filtered = Object.create(null) as Record<string, CharacterSkill[]>;

    Object.entries(groupedSkills).forEach(([category, skills]) => {
      // Category-level: group filters
      const catLabel = (CATEGORY_LABELS[category] || category).toLowerCase();
      const catKey = category.toLowerCase();
      if (!applyFilterGroup(groupF, (f) => catLabel.includes(f.value) || catKey.includes(f.value))) return;

      // Skill-level filters
      const matchingSkills = skills.filter((skill) => {
        const name = skill.name.toLowerCase();
        const stat = skill.stat.toLowerCase();

        if (!applyFilterGroup(textF, (f) => name.includes(f.value))) return false;
        if (!applyFilterGroup(statF, (f) => stat.startsWith(f.value))) return false;

        // Level comparison: =N (exact), >N, <N
        if (!applyFilterGroup(lvlF, (f) => {
          const op = f.value[0];
          const n = Number(f.value.slice(1));
          if (op === '>') return skill.level > n;
          if (op === '<') return skill.level < n;
          return skill.level === n; // '='
        })) return false;

        return true;
      });

      if (matchingSkills.length > 0) {
        filtered[category] = matchingSkills;
      }
    });

    return filtered;
  }, [groupedSkills, searchFilters]);

  // Calculate points (every Level costs points; x2 skills cost 2 per level; cultural language free)
  const pointsUsed = useMemo(() => skillCreationCost(mergedSkills, freeLanguage), [mergedSkills, freeLanguage]);

  const pointsRemaining = SKILL_POINTS_TOTAL - pointsUsed;

  // Get current stat values for total column
  const stats = state.character.stats ?? {};

  // Effective EMP after cyberware humanity loss (CPR: current EMP = floor(currentHumanity / 10))
  const effectiveEmp = creationEmp(state.character);

  const toggleCategory = (category: string) => {
    setExpandedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(category)) {
        next.delete(category);
      } else {
        next.add(category);
      }
      return next;
    });
  };

  const handleSkillChange = (skillName: string, delta: number) => {
    const skill = mergedSkills.find((s) => s.name === skillName);
    if (!skill) return;

    const newLevel = nextSkillLevel(skill.level, delta, creationSkillFloor(skillName, freeLanguage));

    dispatch({ type: 'SET_SKILL', name: skillName, level: newLevel, stat: skill.stat });
  };

  const isBasicSkill = (name: string) => BASIC_SKILL_NAMES.has(name);
  const isCulturalLanguage = (name: string) => name === freeLanguage;

  const canDecrement = (skill: CharacterSkill) => {
    return skill.level > creationSkillFloor(skill.name, freeLanguage) && !isFieldLocked(state, skill.name);
  };

  const canIncrement = (skill: CharacterSkill) => {
    return (
      skill.level < CREATION_MAX_SKILL_LEVEL &&
      !isSpecialisationBase(skill.name) &&
      !isFieldLocked(state, skill.name) &&
      pointsRemaining >= getSkillCostMultiplier(skill.name)
    );
  };

  const getStatValue = (statName: string): number => {
    if (statName === 'EMP') return effectiveEmp;
    return (stats as Record<string, number | undefined>)[statName] ?? 0;
  };

  const handleToggleGroupLock = (category: string, skills: CharacterSkill[]) => {
    const allLocked = skills.every((s) => isFieldLocked(state, s.name));
    for (const skill of skills) {
      const currentlyLocked = isFieldLocked(state, skill.name);
      if (allLocked && currentlyLocked) {
        dispatch({ type: 'TOGGLE_LOCK', field: skill.name });
      } else if (!allLocked && !currentlyLocked) {
        dispatch({ type: 'TOGGLE_LOCK', field: skill.name });
      }
    }
    // Auto-expand group when unlocking
    if (allLocked) {
      setExpandedCategories((prev) => {
        if (prev.has(category)) return prev;
        const next = new Set(prev);
        next.add(category);
        return next;
      });
    }
  };

  return (
    <div className="space-y-4">
      {/* Basic skills stay editable when the catalog has no skills */}
      <CatalogNotice availability={catalogAvailability(status, snapshotVersion, catalogSkills)} label="skills" />
      {/* Sticky header: search + points + column labels */}
      <div className="sticky top-0 z-10 bg-void pb-2 space-y-3">
        {/* Search with operator tooltip */}
        <div className="relative group/search">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted" />
          <Input
            type="text"
            placeholder="Search skills..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            className="pl-9"
          />
          {/* Search operators tooltip — visible on hover or focus */}
          <div className={`absolute left-0 top-full mt-1 z-30 bg-surface border border-border rounded-none px-3 py-2 text-xs shadow-lg w-80 ${
            searchFocused ? 'block' : 'hidden group-hover/search:block'
          }`}>
            <p className="font-semibold text-text mb-1.5">Search Operators</p>
            <div className="space-y-0.5 text-text-muted">
              <p><span className="text-neon-cyan font-mono">group:</span> or <span className="text-neon-cyan font-mono">g:</span>name — Filter by category</p>
              <p><span className="text-neon-cyan font-mono">stat:</span> or <span className="text-neon-cyan font-mono">s:</span>name — Filter by stat</p>
              <p><span className="text-neon-cyan font-mono">lvl:</span> or <span className="text-neon-cyan font-mono">l:</span>N — Exact level (=, &gt;, &lt;)</p>
            </div>
            <div className="border-t border-border mt-1.5 pt-1.5 text-text-muted">
              <p>Prefix any with <span className="text-neon-cyan font-mono">!</span> to negate</p>
              <p className="text-text-muted/70 mt-0.5">l:&gt;3 · !0 · !g:social · l:&lt;2</p>
            </div>
          </div>
        </div>

        {/* Points Counter */}
        <div className="flex items-center justify-between">
          <div className="text-sm">
            <span className="text-text-muted">Points Remaining: </span>
            <span
              className={`font-bold ${
                pointsRemaining === 0
                  ? 'text-neon-green'
                  : pointsRemaining > 0
                  ? 'text-neon-cyan'
                  : 'text-danger'
              }`}
            >
              {pointsRemaining} / {SKILL_POINTS_TOTAL} points
            </span>
            <span className="text-xs text-text-muted">
              {' '}(Basic Skills start at 2 and cost points; Cultural Origin language Level 4 is free)
            </span>
          </div>
          <span className="text-xs text-text-muted">Max level {CREATION_MAX_SKILL_LEVEL} at creation</span>
        </div>

        {/* Compliance Badge */}
        <ComplianceBadge warnings={warnings} field="skills" />

        {/* Column header */}
        <div className="flex items-center gap-2 px-4 text-xs text-text-muted border-b border-border pb-1">
          <span className="flex-1">Skill</span>
          <span className="w-8 text-center">Lvl</span>
          <span className="w-8 text-center" title="Stat + Skill Level">Total</span>
          <span className="w-10 text-center">Stat</span>
          <span className="w-[104px]"></span>
        </div>
      </div>

      {/* Skill Categories */}
      <div className="space-y-3">
        {Object.entries(filteredGroups)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([category, skills]) => {
            const isExpanded = expandedCategories.has(category);
            const label = CATEGORY_LABELS[category] || category;
            const allLocked = skills.every((s) => isFieldLocked(state, s.name));

            return (
              <div key={category} className="border border-border rounded-none">
                {/* Category Header */}
                <div className="flex items-center justify-between px-4 py-2 bg-surface hover:bg-surface/80 transition-colors">
                  <button
                    type="button"
                    onClick={() => toggleCategory(category)}
                    className="flex items-center gap-2 flex-1"
                  >
                    {isExpanded ? (
                      <ChevronDown className="w-4 h-4 text-text-muted" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-text-muted" />
                    )}
                    <span className="font-semibold text-sm">
                      {label} ({skills.filter((s) => !isAddRow(s)).length})
                    </span>
                    {allLocked && (
                      <Badge variant="outline" className="text-xs text-neon-cyan border-neon-cyan/50">
                        Locked
                      </Badge>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleGroupLock(category, skills)}
                    className="p-1 rounded-none hover:bg-surface/60 transition-colors"
                    title={allLocked ? 'Unlock all in group' : 'Lock all in group'}
                  >
                    {allLocked ? (
                      <Lock className="w-4 h-4 text-neon-cyan" />
                    ) : (
                      <Unlock className="w-4 h-4 text-text-muted" />
                    )}
                  </button>
                </div>

                {/* Skill Rows */}
                {isExpanded && (
                  <div className="divide-y divide-border">
                    {skills.map((skill, rowIndex) => {
                      const statVal = getStatValue(skill.stat);
                      const total = statVal + skill.level;
                      const description = skillDescriptions.get(skill.name) ?? skillDescriptions.get(parseSpecialised(skill.name)?.base ?? '');
                      const bare = isSpecialisationBase(skill.name);
                      if (isAddRow(skill)) {
                        return <SpecialtyRow key={skill.name} skill={skill} description={description} skills={state.character.skills ?? []} dispatch={dispatch} />;
                      }
                      const isLastInGroup = rowIndex === skills.length - 1;

                      return (
                        <div
                          key={skill.name}
                          className="group flex items-center gap-2 px-4 py-2 hover:bg-surface/50 transition-colors relative"
                        >
                          {/* Name + tooltip */}
                          <div className="flex-1 flex items-center gap-2 min-w-0">
                            <span className="text-sm truncate" title={description}>
                              {skill.name}
                            </span>
                            {bare && <SpecialtyField base={skill.name} stat={skill.stat} label="Name" skills={state.character.skills ?? []} dispatch={dispatch} />}
                            {removableSpecialty(skill) && (
                              <Button
                                variant="ghost" size="sm" className="h-7 w-7 p-0" aria-label={`Remove ${skill.name}`}
                                onClick={() => dispatch({ type: 'REMOVE_SPECIALISED', name: skill.name })}
                              >
                                <X className="w-3 h-3" />
                              </Button>
                            )}
                            {isBasicSkill(skill.name) && (
                              <Badge variant="outline" className="text-xs flex-shrink-0">
                                Basic
                              </Badge>
                            )}
                            {isCulturalLanguage(skill.name) && (
                              <Badge variant="outline" className="text-xs flex-shrink-0 text-neon-green border-neon-green/50">
                                {CULTURAL_LANGUAGE.level} levels free
                              </Badge>
                            )}
                            {getSkillCostMultiplier(skill.name) === 2 && (
                              <Badge variant="outline" className="text-xs flex-shrink-0 text-warning border-warning/50">
                                2 points per level
                              </Badge>
                            )}
                            {/* Hover description — show above for last row to avoid clip */}
                            {description && (
                              <span
                                className={`hidden group-hover:block absolute left-0 z-20 bg-surface border border-border rounded-none px-3 py-1.5 text-xs text-text-muted shadow-lg max-w-xs whitespace-normal ${
                                  isLastInGroup ? 'bottom-full mb-1' : 'top-full mt-1'
                                }`}
                              >
                                {description}
                              </span>
                            )}
                          </div>

                          {/* Skill level */}
                          <span className="w-8 text-center text-neon-cyan font-bold">
                            {skill.level}
                          </span>

                          {/* Total (stat + skill) */}
                          <span className="w-8 text-center text-sm font-semibold text-text">
                            {total}
                          </span>

                          {/* Stat type label */}
                          <span className="w-10 text-center text-xs text-text-muted">
                            {skill.stat}
                          </span>

                          {/* Controls */}
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`Lower ${skill.name}`}
                              onClick={() => handleSkillChange(skill.name, -1)}
                              disabled={!canDecrement(skill)}
                              className="h-7 w-7 p-0"
                            >
                              <Minus className="w-3 h-3" />
                            </Button>

                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`Raise ${skill.name}`}
                              onClick={() => handleSkillChange(skill.name, 1)}
                              disabled={!canIncrement(skill)}
                              className="h-7 w-7 p-0"
                            >
                              <Plus className="w-3 h-3" />
                            </Button>

                            <LockToggle
                              locked={isFieldLocked(state, skill.name)}
                              onToggle={() =>
                                dispatch({ type: 'TOGGLE_LOCK', field: skill.name })
                              }
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
      </div>
    </div>
  );
}

type SpecialtyProps = { skills: CharacterSkill[]; dispatch: StepProps['dispatch'] };

/** #496: the row of a skill that is learned per specialty; each added specialty is a skill of its own (Core PDF p.83-84). */
function SpecialtyRow({ skill, description, ...rest }: SpecialtyProps & { skill: CharacterSkill; description?: string }) {
  return (
    <div className="flex items-center gap-2 px-4 py-2" data-specialty={skill.name}>
      <span className="text-sm text-text-muted" title={description}>{skill.name}:</span>
      <SpecialtyField base={skill.name} stat={skill.stat} label="Add" {...rest} />
    </div>
  );
}

function SpecialtyField({ base, stat, label, skills, dispatch }: SpecialtyProps & { base: string; stat: CharacterSkill['stat']; label: 'Add' | 'Name' }) {
  const [draft, setDraft] = useState('');
  const text = draft.trim();
  const name = buildSpecialisedName(base, text, skills);
  const full = label === 'Add' && !specialtyRoom(skills);
  const submit = () => {
    if (!name || full) return;
    dispatch({ type: 'ADD_SPECIALISED', base, specialisation: text, stat });
    setDraft('');
  };
  return (
    <>
      <Input
        value={draft}
        maxLength={60}
        aria-label={`${base}: ${specialisationPrompt(base)}`}
        placeholder={specialisationPrompt(base)}
        className="h-7 w-[22rem] max-w-full"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
      />
      <Button variant="outline" size="sm" className="h-7" disabled={!name || full} aria-label={`${label} ${base} specialty`} onClick={submit}>{label}</Button>
      {text !== '' && !name && (
        <span className="text-xs text-warning">
          {buildSpecialisedName(base, text, []) ? 'Already on the list' : 'Letters, numbers, spaces, - and \' only'}
        </span>
      )}
      {full && <span className="text-xs text-warning">The skill list is full</span>}
    </>
  );
}

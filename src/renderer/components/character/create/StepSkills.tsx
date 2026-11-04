import { useState, useMemo, useEffect } from 'react';
import { ChevronDown, ChevronRight, Search, Minus, Plus, Lock, Unlock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { LockToggle } from './LockToggle';
import { ComplianceBadge } from './ComplianceBadge';
import { isFieldLocked, BASIC_SKILLS, BASIC_SKILL_NAMES, getSkillCostMultiplier } from './wizardState';
import { SKILL_POINTS_TOTAL } from './compliance';
import { getSkills } from '@shared/data/GameDataLoader';
import type { StepProps } from './WizardShell';
import type { CharacterSkill, CharacterCyberware } from '@shared/types/character';
import type { Skill } from '@shared/types/gamedata';

const MAX_SKILL_LEVEL = 6; // Complete Package: no skill above 6 at creation

// Skill name mapping for basic skills
const BASIC_SKILL_MAP: Record<string, string> = {
  'Language': 'Language (Streetslang)',
  'Local Expert': 'Local Expert (Your Home)',
};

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

export function StepSkills({ state, dispatch, warnings }: StepProps) {
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(
    new Set(Object.keys(CATEGORY_LABELS))
  );
  const [searchTerm, setSearchTerm] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);

  // Build skill description lookup from JSON
  const skillDescriptions = useMemo(() => {
    const allSkills = getSkills();
    const map = new Map<string, string>();
    allSkills.forEach((s) => {
      map.set(s.name, s.description);
      const mappedName = BASIC_SKILL_MAP[s.name];
      if (mappedName) map.set(mappedName, s.description);
    });
    return map;
  }, []);

  // Merge basic skills from state with all skills from JSON
  const mergedSkills = useMemo(() => {
    const allSkills = getSkills();
    const stateSkillsMap = new Map<string, CharacterSkill>();

    (state.character.skills || []).forEach((skill) => {
      stateSkillsMap.set(skill.name, skill);
    });

    const result: CharacterSkill[] = [];
    const processedNames = new Set<string>();

    allSkills.forEach((jsonSkill: Skill) => {
      const mappedName = BASIC_SKILL_MAP[jsonSkill.name];
      const existingSkill = mappedName
        ? stateSkillsMap.get(mappedName)
        : stateSkillsMap.get(jsonSkill.name);

      if (existingSkill) {
        result.push(existingSkill);
        processedNames.add(existingSkill.name);
      } else {
        result.push({
          name: jsonSkill.name,
          level: 0,
          stat: jsonSkill.stat,
        });
        processedNames.add(jsonSkill.name);
      }
    });

    (state.character.skills || []).forEach((skill) => {
      if (!processedNames.has(skill.name)) {
        result.push(skill);
      }
    });

    return result;
  }, [state.character.skills]);

  // Initialize full skill list on mount if only basic skills exist
  useEffect(() => {
    if (state.character.skills?.length === BASIC_SKILLS.length) {
      dispatch({ type: 'SET_FIELD', field: 'skills', value: mergedSkills });
    }
  }, [state.character.skills?.length, mergedSkills, dispatch]);

  // Group skills by category
  const groupedSkills = useMemo(() => {
    const allSkills = getSkills();
    const categoryMap = new Map<string, Skill>();

    allSkills.forEach((skill) => {
      categoryMap.set(skill.name, skill);
      const mappedName = BASIC_SKILL_MAP[skill.name];
      if (mappedName) {
        categoryMap.set(mappedName, skill);
      }
    });

    // F1: null-prototype map — catalog strings are used as keys
    const groups = Object.create(null) as Record<string, CharacterSkill[]>;

    mergedSkills.forEach((charSkill) => {
      const jsonSkill = categoryMap.get(charSkill.name);
      const category = jsonSkill?.category || 'education';

      if (!groups[category]) {
        groups[category] = [];
      }
      groups[category].push(charSkill);
    });

    return groups;
  }, [mergedSkills]);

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

  // Calculate points (x2 skills cost double per level above baseline)
  const pointsUsed = useMemo(() => {
    return mergedSkills.reduce((sum, s) => {
      const baseline = BASIC_SKILL_NAMES.has(s.name) ? 2 : 0;
      const aboveBaseline = s.level - baseline;
      return sum + aboveBaseline * getSkillCostMultiplier(s.name);
    }, 0);
  }, [mergedSkills]);

  const pointsRemaining = SKILL_POINTS_TOTAL - pointsUsed;

  // Get current stat values for total column
  const stats = state.character.stats ?? {};

  // Effective EMP after cyberware humanity loss (CPR: current EMP = floor(currentHumanity / 10))
  const effectiveEmp = useMemo(() => {
    const baseEmp = stats.EMP ?? 2;
    const cyberwareList = (state.character.cyberware ?? []).filter(
      (c): c is CharacterCyberware => typeof c !== 'string'
    );
    const cyberwareCost = cyberwareList.reduce((sum, c) => sum + (c.humanity_cost ?? 0), 0);
    return Math.max(0, Math.floor((baseEmp * 10 - cyberwareCost) / 10));
  }, [stats.EMP, state.character.cyberware]);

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

    const minLevel = BASIC_SKILL_NAMES.has(skillName) ? 2 : 0;
    const newLevel = Math.max(minLevel, Math.min(MAX_SKILL_LEVEL, skill.level + delta));

    dispatch({ type: 'SET_SKILL', name: skillName, level: newLevel, stat: skill.stat });
  };

  const isBasicSkill = (name: string) => BASIC_SKILL_NAMES.has(name);

  const canDecrement = (skill: CharacterSkill) => {
    const minLevel = isBasicSkill(skill.name) ? 2 : 0;
    return skill.level > minLevel && !isFieldLocked(state, skill.name);
  };

  const canIncrement = (skill: CharacterSkill) => {
    return (
      skill.level < MAX_SKILL_LEVEL &&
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
              {pointsRemaining} / {SKILL_POINTS_TOTAL}
            </span>
          </div>
          <span className="text-xs text-text-muted">Max level 6 at creation</span>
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
                      {label} ({skills.length})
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
                      const description = skillDescriptions.get(skill.name);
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
                            {isBasicSkill(skill.name) && (
                              <Badge variant="outline" className="text-xs flex-shrink-0">
                                Basic
                              </Badge>
                            )}
                            {getSkillCostMultiplier(skill.name) === 2 && (
                              <Badge variant="outline" className="text-xs flex-shrink-0 text-warning border-warning/50">
                                x2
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
                              onClick={() => handleSkillChange(skill.name, -1)}
                              disabled={!canDecrement(skill)}
                              className="h-7 w-7 p-0"
                            >
                              <Minus className="w-3 h-3" />
                            </Button>

                            <Button
                              variant="ghost"
                              size="sm"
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

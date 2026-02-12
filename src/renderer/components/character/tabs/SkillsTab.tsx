import { useState } from 'react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import type { CyberpunkCharacter } from '@shared/types/character';

interface SkillsTabProps {
  character: CyberpunkCharacter;
}

export function SkillsTab({ character }: SkillsTabProps) {
  const skills = character.skills;
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());

  if (!skills || skills.length === 0) {
    return (
      <div className="pt-4">
        <p className="text-sm text-text-muted">No skills recorded</p>
      </div>
    );
  }

  // Group skills by stat (null-prototype object prevents prototype pollution)
  const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const grouped = skills.reduce<Record<string, typeof skills>>((acc, skill) => {
    const stat = skill.stat || 'Other';
    if (PROTO_KEYS.has(stat)) return acc;
    if (!acc[stat]) acc[stat] = [];
    acc[stat].push(skill);
    return acc;
  }, Object.create(null) as Record<string, typeof skills>);

  // Sort group names alphabetically
  const sortedStats = Object.keys(grouped).sort();

  const toggleGroup = (stat: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(stat)) next.delete(stat);
      else next.add(stat);
      return next;
    });
  };

  return (
    <div className="space-y-3 pt-4">
      {sortedStats.map((stat) => {
        const isExpanded = expandedGroups.has(stat);
        const groupSkills = grouped[stat];
        return (
          <Card key={stat}>
            <CardHeader
              className="pb-2 cursor-pointer select-none"
              onClick={() => toggleGroup(stat)}
            >
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm">{stat}</CardTitle>
                <span className="text-xs text-text-muted">
                  {groupSkills.length} skill{groupSkills.length !== 1 ? 's' : ''} {isExpanded ? '▾' : '▸'}
                </span>
              </div>
            </CardHeader>
            {isExpanded && (
              <CardContent>
                <div className="space-y-1">
                  {groupSkills.map((skill) => (
                    <div key={skill.name} className="flex justify-between text-sm">
                      <span className="text-text">{skill.name}</span>
                      <span className="text-text font-mono">{skill.level}</span>
                    </div>
                  ))}
                </div>
              </CardContent>
            )}
          </Card>
        );
      })}
    </div>
  );
}

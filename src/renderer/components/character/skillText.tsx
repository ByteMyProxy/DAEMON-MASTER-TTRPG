import { useId, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Info } from 'lucide-react';
import { normSkillName, parseSpecialised } from '@shared/rules/improvement';
import type { Skill } from '@shared/types/gamedata';
import { stripInvisible } from '@shared/utils/displayText';

/** Skill name -> description from the catalog; a specialty (`Science (Biology)`) has its base skill's text. */
export function skillDescription(byName: ReadonlyMap<string, string>, name: string): string | undefined {
  return byName.get(normSkillName(name)) ?? byName.get(normSkillName(parseSpecialised(name)?.base ?? ''));
}

/** #499: the text as paragraphs: what the skill covers, then one for each Base level. */
export const skillParagraphs = (text: string): string[] => stripInvisible(text).split(/ (?=At a Base )/).map((p) => p.trim()).filter(Boolean);

/**
 * #499: shows a skill's description on demand, one at a time. `button(name)` opens and closes it (nothing without a
 * description), `panel(name)` is the open text or null; the caller places both, since the lists are built differently.
 */
export function useSkillText(skills: Skill[]): { button: (name: string) => ReactNode; panel: (name: string) => ReactNode } {
  const id = useId();
  const [open, setOpen] = useState<string | null>(null);
  const byName = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of skills) if (!map.has(normSkillName(s.name))) map.set(normSkillName(s.name), s.description);
    return map;
  }, [skills]);

  return {
    button: (name) => skillDescription(byName, name) && (
      <button
        type="button"
        aria-label={`About ${name}`}
        aria-expanded={open === name}
        aria-controls={open === name ? id : undefined}
        onClick={() => setOpen(open === name ? null : name)}
        className={`flex-shrink-0 p-0.5 hover:text-neon-cyan ${open === name ? 'text-neon-cyan' : 'text-text-muted'}`}
      >
        <Info className="w-3.5 h-3.5" />
      </button>
    ),
    panel: (name) => {
      const text = open === name ? skillDescription(byName, name) : undefined;
      return text ? (
        <div id={id} className="space-y-1 border-l border-neon-cyan/40 pl-3 text-left text-xs leading-relaxed text-text-muted">
          {skillParagraphs(text).map((p, i) => <p key={i}>{p}</p>)}
        </div>
      ) : null;
    },
  };
}

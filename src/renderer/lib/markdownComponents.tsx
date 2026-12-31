import type { Components } from 'react-markdown';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useCharacterLibraryStore } from '@/state/characterLibraryStore';
import { useNpcStore } from '@/state/npcStore';
import { getMissionCandidates } from '@/lib/entityTokenizer';
import { useWorldStore } from '@/state/worldStore';
import { COMPONENT_REGISTRY } from '@/components/layout/componentRegistry';
import type { ComponentKey } from '@/components/layout/componentRegistry';

/** The decoded link path, or null when its percent-encoding is malformed: GM text must never throw in a render (#704). */
function decodeLinkPath(path: string): string | null {
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

// ── EntityAnchor — handles entity:// links injected by entity tokenizer ────

function EntityAnchor({ href, children }: { href?: string; children?: React.ReactNode }) {
  const openWindow = useWindowManagerStore((s) => s.openWindow);
  const npcs = useNpcStore((s) => s.npcs);
  if (href?.startsWith('entity://')) {
    const rest = href.slice('entity://'.length);
    const slash = rest.indexOf('/');
    const rawKey = slash === -1 ? rest : rest.slice(0, slash);
    // Validate componentKey against the registry before opening — prevents an LLM-injected
    // entity:// link from calling openWindow with an arbitrary key.
    if (!Object.hasOwn(COMPONENT_REGISTRY, rawKey)) {
      return <span className="text-text-muted">{children}</span>;
    }
    const componentKey = rawKey as ComponentKey;
    // Resolve entity-specific props so the window opens to the correct record.
    const props: Record<string, unknown> = {};
    if (rawKey === 'npc' && slash !== -1) {
      const name = decodeLinkPath(rest.slice(slash + 1));
      if (name === null) return <span className="text-text-muted">{children}</span>;
      const npc = npcs.find((n) => n.name.toLowerCase() === name.toLowerCase());
      if (npc) props.npcId = npc.id;
    }
    if (rawKey === 'world' && slash !== -1) {
      const name = decodeLinkPath(rest.slice(slash + 1));
      if (name === null) return <span className="text-text-muted">{children}</span>;
      const entry = useWorldStore.getState().entities.find((e) => e.name === name);
      if (entry) props.entityId = entry.id;
      else props.npcName = name;
    }
    if (rawKey === 'character' && slash !== -1) {
      const name = decodeLinkPath(rest.slice(slash + 1));
      const char = useCharacterLibraryStore.getState().libraryCharacters.find((c) => c.name === name);
      if (char) props.characterId = char.id;
    }
    if (rawKey === 'missions' && slash !== -1) {
      const name = decodeLinkPath(rest.slice(slash + 1));
      Object.assign(props, getMissionCandidates().find((c) => c.name === name)?.props);
    }
    return (
      <button
        onClick={() => openWindow(componentKey, props)}
        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-xs
          bg-neon-cyan/10 text-neon-cyan border border-neon-cyan/30
          hover:bg-neon-cyan/20 transition-colors font-mono"
      >
        {children}
      </button>
    );
  }
  return <a href={href} className="text-neon-cyan underline">{children}</a>;
}

// ── Link URI allowlist — extends react-markdown v8 default to allow entity:// ─

const SAFE_PROTOCOLS = ['http', 'https', 'mailto', 'tel', 'entity'];

export function gmTransformLinkUri(uri: string): string {
  const url = (uri || '').trim();
  if (url.charAt(0) === '#' || url.charAt(0) === '/') return url;
  const colon = url.indexOf(':');
  if (colon === -1) return url;
  for (const protocol of SAFE_PROTOCOLS) {
    if (colon === protocol.length && url.slice(0, protocol.length).toLowerCase() === protocol) {
      return url;
    }
  }
  return '';
}

// ── Player markdown component map ───────────────────────────────────────────
// Inline-only: allows *italic* and **bold** for RP conventions (actions,
// inner monologue, emphasis). All structural elements (headers, lists,
// blockquotes, code, links) are collapsed to plain text so stray characters
// in player input cannot produce unexpected layout or mislead the GM context.

export const PLAYER_MARKDOWN_COMPONENTS: Components = {
  p:          ({ children }) => <span className="block">{children}</span>,
  strong:     ({ children }) => <strong className="font-semibold">{children}</strong>,
  em:         ({ children }) => <em className="italic">{children}</em>,
  h1:         ({ children }) => <>{children}</>,
  h2:         ({ children }) => <>{children}</>,
  h3:         ({ children }) => <>{children}</>,
  h4:         ({ children }) => <>{children}</>,
  h5:         ({ children }) => <>{children}</>,
  h6:         ({ children }) => <>{children}</>,
  ul:         ({ children }) => <>{children}</>,
  ol:         ({ children }) => <>{children}</>,
  li:         ({ children }) => <span className="block">{children}</span>,
  hr:         () => null,
  blockquote: ({ children }) => <>{children}</>,
  pre:        ({ children }) => <>{children}</>,
  code:       ({ children }) => <span>{children}</span>,
  a:          ({ children }) => <>{children}</>,
};

// ── GM markdown component map ────────────────────────────────────────────────

export const GM_MARKDOWN_COMPONENTS: Components = {
  p:          ({ children }) => <p className="mb-2 last:mb-0 leading-relaxed">{children}</p>,
  strong:     ({ children }) => <strong className="font-semibold text-text-primary">{children}</strong>,
  em:         ({ children }) => <em className="italic text-text-muted">{children}</em>,
  h1:         ({ children }) => <h1 className="text-base font-bold text-neon-cyan mt-3 mb-1 tracking-wide">{children}</h1>,
  h2:         ({ children }) => <h2 className="text-sm font-bold text-neon-cyan mt-2 mb-1 tracking-wide">{children}</h2>,
  h3:         ({ children }) => <h3 className="text-sm font-semibold text-text-primary mt-2 mb-1">{children}</h3>,
  ul:         ({ children }) => <ul className="list-disc list-inside mb-2 space-y-0.5">{children}</ul>,
  ol:         ({ children }) => <ol className="list-decimal list-inside mb-2 space-y-0.5">{children}</ol>,
  li:         ({ children }) => <li className="text-sm leading-relaxed">{children}</li>,
  hr:         () => <hr className="border-border my-3" />,
  blockquote: ({ children }) => <blockquote className="border-l-2 border-neon-cyan/50 pl-3 my-2 text-text-muted italic">{children}</blockquote>,
  pre:        ({ children }) => <pre className="font-mono text-xs bg-surface p-2 my-2 overflow-x-auto border border-border whitespace-pre-wrap">{children}</pre>,
  code:       ({ children }) => <code className="font-mono text-xs bg-surface px-1">{children}</code>,
  table:      ({ children }) => (
    <div className="overflow-x-auto my-2">
      <table className="w-full text-xs border-collapse border border-border">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-surface">{children}</thead>,
  tbody: ({ children }) => <tbody>{children}</tbody>,
  tr:    ({ children }) => <tr className="even:bg-surface/30">{children}</tr>,
  th:    ({ children }) => <th className="border border-border px-2 py-1 text-left font-semibold text-neon-cyan whitespace-nowrap">{children}</th>,
  td:    ({ children }) => <td className="border border-border px-2 py-1 align-top">{children}</td>,
  a:     EntityAnchor,
};

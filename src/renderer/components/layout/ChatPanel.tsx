import { useEffect, useMemo, useRef, useState, useCallback, KeyboardEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Components } from 'react-markdown';
import { getEntityCandidates, tokenizeEntities } from '@/lib/entityTokenizer';
import { parseRollRequestFence, stripRollRequestFence } from '@/lib/mechanicsDispatcher';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { COMPONENT_REGISTRY } from '@/components/layout/componentRegistry';
import type { ComponentKey } from '@/components/layout/componentRegistry';
import { MessageSquare, ThumbsUp, ThumbsDown, RotateCcw, Send, Plus, History, Pencil, Check, X, CornerDownLeft } from 'lucide-react';
import { useChatStore } from '@/state/chatStore';
import { useGMContextStore } from '@/state/gmContextStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useSessionStore } from '@/state/sessionStore';
import { useCombatStore } from '@/state/combatStore';
import { useCharacterStore } from '@/state/characterStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { useReputationStore } from '@/state/reputationStore';
import { apiClient } from '@/lib/api';
import { mechanicsDispatcher } from '@/lib/mechanicsDispatcher';
import { SessionHistoryDrawer } from './SessionHistoryDrawer';
import type { ChatMessage, MechanicsBlock } from '@shared/types/chat';

// ── EntityAnchor — handles entity:// links injected by entity tokenizer ────

function EntityAnchor({ href, children }: { href?: string; children?: React.ReactNode }) {
  const openWindow = useWindowManagerStore((s) => s.openWindow);
  if (href?.startsWith('entity://')) {
    const rest = href.slice('entity://'.length);
    const slash = rest.indexOf('/');
    const rawKey = slash === -1 ? rest : rest.slice(0, slash);
    // Validate componentKey against the registry before opening — prevents an LLM-injected
    // entity:// link from calling openWindow with an arbitrary key.
    if (!(rawKey in COMPONENT_REGISTRY)) {
      return <span className="text-text-muted">{children}</span>;
    }
    const componentKey = rawKey as ComponentKey;
    return (
      <button
        onClick={() => openWindow(componentKey, {})}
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

// ── Link URI transform: extend react-markdown v8 default to allow entity:// ─
// The default uriTransformer only allows http/https/mailto/tel and converts
// everything else to javascript:void(0). We allow entity:// for entity chips.

const SAFE_PROTOCOLS = ['http', 'https', 'mailto', 'tel', 'entity'];

function gmTransformLinkUri(uri: string): string {
  const url = (uri || '').trim();
  if (url.charAt(0) === '#' || url.charAt(0) === '/') return url;
  const colon = url.indexOf(':');
  if (colon === -1) return url;
  for (const protocol of SAFE_PROTOCOLS) {
    if (colon === protocol.length && url.slice(0, protocol.length).toLowerCase() === protocol) {
      return url;
    }
  }
  return 'javascript:void(0)';
}

// ── GM Markdown renderer ────────────────────────────────────────────────────

const GM_MARKDOWN_COMPONENTS: Components = {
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

// ── MechanicsCard ──────────────────────────────────────────────────────────

function MechanicsCard({ block }: { block: MechanicsBlock }) {
  return (
    <div className="mt-2 border border-neon-cyan/30 bg-void p-2 text-xs font-mono text-text-muted">
      <div className="flex items-center justify-between mb-1">
        <span className="text-neon-cyan text-xs font-bold tracking-wider">MECHANICS</span>
        {block.state_mutations && block.state_mutations.length > 0 && (
          <span className="px-2 py-0.5 text-xs border border-text-muted text-text-muted">
            Applied
          </span>
        )}
      </div>
      {block.roll && (
        <div className="mb-1">
          <span className="text-text-muted">Roll: </span>
          <span className={block.roll.result === 'HIT' || block.roll.result === 'CRITICAL' ? 'text-neon-cyan' : 'text-red-400'}>
            {block.roll.skill} {block.roll.base} vs DV {block.roll.dv} → {block.roll.result}
          </span>
        </div>
      )}
      {block.damage && (
        <div className="mb-1">
          <span className="text-text-muted">Damage: </span>
          <span className="text-red-400">{block.damage.amount} to {block.damage.location}</span>
          <span className="text-text-muted"> (SP remaining: {block.damage.armor_remaining})</span>
        </div>
      )}
      {block.state_mutations && block.state_mutations.length > 0 && (
        <div>
          <span className="text-text-muted">Mutations: </span>
          {block.state_mutations.map((m, i) => (
            <span key={i} className="block text-xs pl-2">
              {m.field}: {m.delta !== undefined ? (m.delta >= 0 ? `+${m.delta}` : m.delta) : String(m.value)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// ── MessageBubble ──────────────────────────────────────────────────────────

function MessageBubble({
  message,
  campaignId,
  onFeedback,
  isAnimating,
  onAnimationComplete,
}: {
  message: ChatMessage;
  campaignId: string;
  onFeedback: (messageId: string, type: 'up' | 'down' | 'regen') => void;
  isAnimating?: boolean;
  onAnimationComplete?: () => void;
}) {
  const isPlayer = message.role === 'player';
  const fullContent = message.content;

  // Typewriter state — only active for newly-arrived assistant messages.
  // isAnimating is always correct on first mount (computed synchronously in ChatPanel),
  // so useState initialises to '' for new messages and fullContent for history.
  const [displayed, setDisplayed] = useState(isAnimating ? '' : fullContent);

  useEffect(() => {
    if (!isAnimating || !fullContent) return;
    const charDelay = Math.max(2, Math.min(10, 1500 / fullContent.length));
    let i = 0;
    const timer = setInterval(() => {
      i++;
      setDisplayed(fullContent.slice(0, i));
      if (i >= fullContent.length) {
        clearInterval(timer);
        onAnimationComplete?.();
      }
    }, charDelay);
    return () => clearInterval(timer);
  }, [isAnimating, fullContent, onAnimationComplete]);

  const mechanics = !isPlayer ? mechanicsDispatcher.parseFence(displayed) : null;
  const rollRequest = !isPlayer ? parseRollRequestFence(displayed) : null;
  // Strip ALL fence types before passing to ReactMarkdown — unfenced HTML comments like
  // <!--ROLL_REQUEST--> are silently dropped by react-markdown (no rehype-raw), producing
  // invisible blank bubbles when the GM emits only a fence block.
  let displayText = mechanics ? mechanicsDispatcher.stripFence(displayed) : displayed;
  if (rollRequest) displayText = stripRollRequestFence(displayText);

  // Tokenize entity names into clickable chips — only for finalized GM messages (not streaming)
  const isStreamingMsg = isAnimating;
  const candidates = useMemo(
    () => (!isPlayer && !isStreamingMsg ? getEntityCandidates() : []),
    [isPlayer, isStreamingMsg]
  );
  const tokens = useMemo(
    () => (!isPlayer && !isStreamingMsg ? tokenizeEntities(displayText, candidates) : null),
    [displayText, isPlayer, isStreamingMsg, candidates]
  );

  // Extract RAG citations from metadata
  const citations = message.metadata?.retrieval?.chunks
    ?.filter((c) => c.score > 0.5)
    .slice(0, 3) ?? [];

  return (
    <div className={`flex ${isPlayer ? 'justify-end' : 'justify-start'} mb-3`}>
      <div className={`${isPlayer ? 'max-w-[85%] items-end' : 'w-full items-start'} flex flex-col`}>
        {/* Render text bubble: always for player; for GM only when there's visible text.
            When the GM emits only fence blocks (mechanics/roll-request) and no narrative,
            displayText is empty — skip the bubble so it doesn't render as a ghost box.
            A fallback indicator is shown below if there's also no mechanics or roll card. */}
        {(isPlayer || displayText) ? (
          <div
            className={`rounded px-3 py-2 text-sm text-text-primary break-words ${
              isPlayer
                ? 'bg-surface border border-neon-cyan/40 text-right whitespace-pre-wrap'
                : 'bg-void border border-border'
            }`}
          >
            {isPlayer ? (
              displayText
            ) : ( // nosemgrep: typescript.react.security.react-markdown-insecure-html.react-markdown-insecure-html -- gmTransformLinkUri is an explicit allowlist (http/https/mailto/tel/entity), strictly more restrictive than the react-markdown default
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={GM_MARKDOWN_COMPONENTS} transformLinkUri={gmTransformLinkUri}>
                {tokens
                  ? tokens.map((t) =>
                      typeof t === 'string'
                        ? t
                        : `[${t.matchedText}](entity://${t.componentKey}/${encodeURIComponent(t.name)})`
                    ).join('')
                  : displayText}
              </ReactMarkdown>
            )}
          </div>
        ) : (!mechanics && !rollRequest) ? (
          /* Truly empty GM response — no narrative, no mechanics, no roll request.
             Show a minimal indicator so the user knows the GM responded. */
          <div className="rounded px-3 py-2 text-xs text-text-muted bg-void border border-border/50 italic">
            [no response]
          </div>
        ) : null}

        {citations.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-1">
            {citations.map((c, i) => (
              <span key={i} className="text-xs text-text-muted bg-void border border-border px-1">
                [{c.source_id.replace(/\.[^.]+$/, '')}]
              </span>
            ))}
          </div>
        )}

        {mechanics && (
          <MechanicsCard block={mechanics} />
        )}

        {rollRequest && (
          <div className="mt-2 border border-neon-cyan/30 bg-void px-3 py-2 text-xs font-mono">
            <span className="text-neon-cyan/60 tracking-wider uppercase mr-2">Roll</span>
            <span className="text-text-muted">{rollRequest.label}</span>
            {rollRequest.dice && (
              <span className="ml-2 text-neon-cyan">{rollRequest.dice}</span>
            )}
            {rollRequest.dv !== undefined && (
              <span className="ml-2 text-text-muted">DV {rollRequest.dv}</span>
            )}
          </div>
        )}

        {!isPlayer && (
          <div className="flex gap-1 mt-1 opacity-0 hover:opacity-100 transition-opacity group-hover:opacity-100">
            <button
              onClick={() => onFeedback(message.id, 'up')}
              className="p-1 text-text-muted hover:text-neon-cyan transition-colors"
              title="Good response"
            >
              <ThumbsUp className="w-3 h-3" />
            </button>
            <button
              onClick={() => onFeedback(message.id, 'down')}
              className="p-1 text-text-muted hover:text-red-400 transition-colors"
              title="Bad response"
            >
              <ThumbsDown className="w-3 h-3" />
            </button>
            <button
              onClick={() => onFeedback(message.id, 'regen')}
              className="p-1 text-text-muted hover:text-neon-cyan transition-colors"
              title="Regenerate"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── StreamingBubble ────────────────────────────────────────────────────────

function StreamingBubble({ content }: { content: string }) {
  if (!content) {
    return (
      <div className="flex justify-start mb-3">
        <div className="bg-void border border-border/50 rounded px-3 py-2 text-sm text-text-muted font-mono flex items-center gap-2">
          <span className="text-neon-cyan/60 text-xs tracking-widest uppercase">GM</span>
          <span className="flex gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-neon-cyan/50 animate-bounce" style={{ animationDelay: '0ms' }} />
            <span className="w-1.5 h-1.5 rounded-full bg-neon-cyan/50 animate-bounce" style={{ animationDelay: '150ms' }} />
            <span className="w-1.5 h-1.5 rounded-full bg-neon-cyan/50 animate-bounce" style={{ animationDelay: '300ms' }} />
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className="flex justify-start mb-3">
      <div className="w-full bg-void border border-border rounded px-3 py-2 text-sm text-text-primary break-words">
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={GM_MARKDOWN_COMPONENTS}>
          {content}
        </ReactMarkdown>
        <span className="inline-block w-1.5 h-3.5 bg-neon-cyan ml-0.5 animate-pulse align-middle" />
      </div>
    </div>
  );
}

// ── SessionTitle (inline rename) ────────────────────────────────────────────

function formatSessionTitle(session: { name: string | null; started_at: string }): string {
  if (session.name) return session.name;
  const d = new Date(session.started_at);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function SessionTitle({ campaignId, sessionId, name, nameLocked, startedAt }: {
  campaignId: string;
  sessionId: string;
  name: string | null;
  nameLocked: boolean;
  startedAt: string;
}) {
  const { renameSession } = useSessionStore();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const displayTitle = name || formatSessionTitle({ name, started_at: startedAt });

  function startEdit() {
    setDraft(name ?? '');
    setEditing(true);
    setTimeout(() => inputRef.current?.select(), 0);
  }

  async function confirmEdit() {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== name) {
      await renameSession(campaignId, sessionId, trimmed).catch(() => {});
    }
    setEditing(false);
  }

  function cancelEdit() {
    setEditing(false);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') { e.preventDefault(); void confirmEdit(); }
    if (e.key === 'Escape') cancelEdit();
  }

  if (editing) {
    return (
      <div className="flex items-center gap-1 flex-1 min-w-0">
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          maxLength={100}
          className="flex-1 min-w-0 bg-void border border-neon-cyan/50 px-1.5 py-0.5 text-xs text-text-primary focus:outline-none"
          autoFocus
        />
        <button onClick={() => void confirmEdit()} className="p-0.5 text-neon-green hover:text-neon-green/80"><Check className="w-3 h-3" /></button>
        <button onClick={cancelEdit} className="p-0.5 text-text-muted hover:text-red-400"><X className="w-3 h-3" /></button>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1 flex-1 min-w-0 group">
      <span className="text-xs text-text-muted truncate">{displayTitle}</span>
      {!nameLocked && (
        <button
          onClick={startEdit}
          className="opacity-0 group-hover:opacity-100 p-0.5 text-text-muted hover:text-neon-cyan transition-opacity"
          title="Rename session"
        >
          <Pencil className="w-2.5 h-2.5" />
        </button>
      )}
    </div>
  );
}

// ── ChatPanel ──────────────────────────────────────────────────────────────

export function ChatPanel() {
  const { messages, streamingContent, isStreaming, error, loadHistory, sendMessage, updateFeedback, clearMessages } = useChatStore();
  const { contexts: gmContexts } = useGMContextStore();
  const { activeCampaign } = useCampaignStore();
  const {
    currentSession,
    browsingSession,
    resumedFromDate,
    dismissResumeBanner,
    setBrowsingSession,
    resumeSession,
    endSession,
    fetchActiveSession,
    fetchSessionHistory,
  } = useSessionStore();

  const [input, setInput] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  // animatingIdRef is written synchronously during render so the new MessageBubble's
  // first render already sees isAnimating=true — preventing the full-content flash.
  const animatingIdRef = useRef<string | null>(null);
  const [, forceRerender] = useState(0);
  const prevStreamingRef = useRef(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const isCreatingSessionRef = useRef(false);
  const justCreatedSessionRef = useRef<'pending' | null>(null);

  // Synchronously detect streaming→done during render (same pass as the new MessageBubble mount)
  if (prevStreamingRef.current && !isStreaming) {
    const lastMsg = messages[messages.length - 1];
    if (lastMsg?.role === 'assistant') {
      animatingIdRef.current = lastMsg.id;
    }
  }
  prevStreamingRef.current = isStreaming;

  const animatingId = animatingIdRef.current;

  const handleAnimationComplete = useCallback(() => {
    animatingIdRef.current = null;
    forceRerender((v) => v + 1);
  }, []);

  // Register store-backed mechanics handlers
  useEffect(() => {
    mechanicsDispatcher.register('combat', (mutations) => {
      const { applyPlayerStatusDelta } = useCombatStore.getState();
      for (const m of mutations) {
        if (m.delta !== undefined) applyPlayerStatusDelta(m.field, m.delta);
      }
    });
    mechanicsDispatcher.register('character', (mutations) => {
      const charState = useCharacterStore.getState();
      for (const m of mutations) {
        if (m.field === 'character.money' && m.delta !== undefined && charState.libraryCharacterId) {
          void useInventoryStore.getState().adjustBalance(
            charState.libraryCharacterId, m.delta, 'GM: mechanics update', 'gm_grant'
          ).catch(() => { /* silent — GM mutations are best-effort */ });
        } else if (m.delta !== undefined) {
          charState.applyCharacterFieldDelta(m.field, m.delta);
        }
      }
    });
    // inventory namespace: handles LLM mutations that use `inventory.balance` field
    mechanicsDispatcher.register('inventory', (mutations) => {
      const { libraryCharacterId } = useCharacterStore.getState();
      if (!libraryCharacterId) return;
      for (const m of mutations) {
        if (m.field === 'inventory.balance' && m.delta !== undefined) {
          void useInventoryStore.getState().adjustBalance(
            libraryCharacterId, m.delta, 'GM: mechanics update', 'gm_grant'
          ).catch(() => { /* silent — GM mutations are best-effort */ });
        }
      }
    });
    // reputation namespace: persists GM-awarded rep, faction, and heat changes
    mechanicsDispatcher.register('reputation', (mutations) => {
      const campaignId = useCampaignStore.getState().activeCampaign?.id;
      if (!campaignId) return;
      for (const m of mutations) {
        if (m.delta === undefined) continue;
        if (m.field === 'reputation.base') {
          void apiClient.post('/api/game/reputation', { campaign_id: campaignId, amount: m.delta, reason: 'GM: mechanics update' })
            .then(() => useReputationStore.getState().fetch(campaignId))
            .catch(() => { /* best-effort */ });
        } else if (m.field === 'reputation.heat') {
          void apiClient.post('/api/game/heat', { campaign_id: campaignId, amount: m.delta, source: 'GM: mechanics update' })
            .then(() => useReputationStore.getState().fetch(campaignId))
            .catch(() => { /* best-effort */ });
        } else if (m.field === 'reputation.heat_decay') {
          void apiClient.post('/api/game/heat-decay', { campaign_id: campaignId })
            .then(() => useReputationStore.getState().fetch(campaignId))
            .catch(() => { /* best-effort */ });
        } else if (m.field.startsWith('reputation.faction.')) {
          const faction = m.field.slice('reputation.faction.'.length);
          if (faction) {
            void apiClient.post('/api/game/faction-rep', { campaign_id: campaignId, faction, amount: m.delta, reason: 'GM: mechanics update' })
              .then(() => useReputationStore.getState().fetch(campaignId))
              .catch(() => { /* best-effort */ });
          }
        }
      }
    });
  }, []);

  // Auto-dispatch mechanics fence when a new assistant message commits from streaming.
  // Gated on animatingId so history loads never trigger dispatch.
  useEffect(() => {
    if (!animatingId) return;
    const last = messages[messages.length - 1];
    if (!last || last.id !== animatingId) return;
    const block = mechanicsDispatcher.parseFence(last.content);
    if (block) mechanicsDispatcher.dispatch(block);
  }, [animatingId, messages]);

  // Restore active session on page refresh — runs once on mount.
  // Reads store state imperatively so it doesn't depend on reactive state changes.
  // This avoids the async timing gap of waiting for activeCampaign to populate via a separate effect.
  useEffect(() => {
    async function restoreOnMount() {
      let campaignId = useCampaignStore.getState().activeCampaign?.id;
      if (!campaignId) {
        await useCampaignStore.getState().fetchActiveCampaign();
        campaignId = useCampaignStore.getState().activeCampaign?.id;
      }
      if (!campaignId) return;
      if (useSessionStore.getState().currentSession) return;
      await useSessionStore.getState().fetchActiveSession(campaignId);
    }
    void restoreOnMount();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps


  // Load history whenever the displayed session changes (current or browsing)
  const displaySessionId = browsingSession?.id ?? currentSession?.id;
  useEffect(() => {
    if (activeCampaign?.id && displaySessionId) {
      // Skip if a new session is being lazily created. The sentinel is set synchronously
      // BEFORE fetchActiveSession so it's visible when this effect fires (the store update
      // inside fetchActiveSession triggers the re-render before the await resolves).
      if (justCreatedSessionRef.current !== null) {
        justCreatedSessionRef.current = null;
        return;
      }
      loadHistory(activeCampaign.id, displaySessionId);
    }
  }, [activeCampaign?.id, displaySessionId, loadHistory]);

  // Auto-scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent]);

  const handleSend = async () => {
    if (!input.trim() || isStreaming || !activeCampaign?.id || browsingSession) return;
    if (isCreatingSessionRef.current) return; // prevent duplicate session creation on rapid clicks
    if (!currentSession?.id) {
      isCreatingSessionRef.current = true;
      // Set sentinel BEFORE fetchActiveSession — the store update inside it triggers a re-render
      // (and the loadHistory effect) before this await resolves, so a post-await write is too late.
      justCreatedSessionRef.current = 'pending';
      try {
        await fetchActiveSession(activeCampaign.id); // auto-creates on 404
      } finally {
        isCreatingSessionRef.current = false;
        justCreatedSessionRef.current = null;
      }
    }
    const sessionId = useSessionStore.getState().currentSession?.id;
    if (!sessionId) return; // creation failed
    const text = input.trim();
    setInput('');
    await sendMessage(activeCampaign.id, sessionId, text, gmContexts);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handleFeedback = async (messageId: string, type: 'up' | 'down' | 'regen') => {
    if (!activeCampaign?.id) return;
    if (type === 'up') await updateFeedback(activeCampaign.id, messageId, { explicit_rating: 1 });
    if (type === 'down') await updateFeedback(activeCampaign.id, messageId, { explicit_rating: -1 });
    if (type === 'regen') await updateFeedback(activeCampaign.id, messageId, { regenerated: true });
  };

  const handleNewChat = async () => {
    if (!activeCampaign?.id || !currentSession?.id) return;
    await endSession(currentSession.id, '', 'new_chat');
    clearMessages();
    // Session creation is deferred — endSession already sets currentSession: null
  };

  const handleOpenHistory = () => {
    if (activeCampaign?.id) {
      void fetchSessionHistory(activeCampaign.id);
    }
    setHistoryOpen(true);
  };

  const isBrowsing = !!browsingSession;
  const inputDisabled = isBrowsing || isStreaming || !activeCampaign;

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between h-12 px-3 border-b border-border flex-shrink-0">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-neon-cyan" />
          <span className="text-sm font-semibold text-neon-cyan tracking-wider">GM CHAT</span>
        </div>
      </div>

      {/* Session sub-header */}
      {activeCampaign && (
        <div className="flex items-center gap-1 px-3 py-1.5 border-b border-border/50 bg-void/30 flex-shrink-0">
          {isBrowsing ? (
            <>
              <span className="text-xs text-text-muted truncate flex-1">
                {formatSessionTitle({ name: browsingSession.name, started_at: browsingSession.started_at })}
              </span>
              <span className="text-xs text-neon-cyan/60 shrink-0">read-only</span>
              <button
                onClick={() => void resumeSession(browsingSession)}
                className="p-0.5 text-text-muted hover:text-neon-green ml-1"
                title="Continue this session"
              >
                <CornerDownLeft className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setBrowsingSession(null)}
                className="p-0.5 text-text-muted hover:text-neon-cyan"
                title="Return to current session"
              >
                <X className="w-3 h-3" />
              </button>
            </>
          ) : (
            <>
              {currentSession ? (
                <>
                  <SessionTitle
                    campaignId={activeCampaign.id}
                    sessionId={currentSession.id}
                    name={currentSession.name}
                    nameLocked={currentSession.name_locked}
                    startedAt={currentSession.started_at}
                  />
                  <button
                    onClick={() => void handleNewChat()}
                    className="p-1 text-text-muted hover:text-neon-cyan hover:bg-neon-cyan/10 transition-colors shrink-0"
                    title="New chat"
                  >
                    <Plus className="w-4.5 h-4.5" />
                  </button>
                </>
              ) : (
                <span className="text-xs text-text-muted italic flex-1">New Session</span>
              )}
              <button
                onClick={handleOpenHistory}
                className="p-1 text-text-muted hover:text-neon-cyan hover:bg-neon-cyan/10 transition-colors shrink-0"
                title="Session history"
              >
                <History className="w-4.5 h-4.5" />
              </button>
            </>
          )}
        </div>
      )}

      {/* Resume banner */}
      {resumedFromDate && !isBrowsing && (
        <div className="flex items-center justify-between px-3 py-1.5 bg-neon-cyan/5 border-b border-neon-cyan/20 flex-shrink-0">
          <span className="text-xs text-neon-cyan/70">
            Resumed from {new Date(resumedFromDate).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
          </span>
          <button
            onClick={dismissResumeBanner}
            className="text-text-muted hover:text-neon-cyan"
            title="Dismiss"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Message list */}
      <div className="flex-1 overflow-y-auto p-3">
        {messages.length === 0 && !isStreaming ? (
          <div className="flex flex-col items-center justify-center h-full text-center">
            <MessageSquare className="w-10 h-10 text-text-muted mb-3 opacity-50" />
            <p className="text-sm text-text-muted">
              {isBrowsing ? 'No messages in this session.' : 'What do you do?'}
            </p>
          </div>
        ) : (
          <>
            {messages.map((msg) => (
              <MessageBubble
                key={msg.id}
                message={msg}
                campaignId={activeCampaign?.id ?? ''}
                onFeedback={handleFeedback}
                isAnimating={msg.id === animatingId}
                onAnimationComplete={msg.id === animatingId ? handleAnimationComplete : undefined}
              />
            ))}
            {isStreaming && <StreamingBubble content={streamingContent} />}
          </>
        )}
        {error && (
          <div className="text-xs text-red-400 text-center mt-2">{error}</div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div className="flex-shrink-0 border-t border-border p-2">
        <div className="flex gap-2 items-end">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={isBrowsing ? 'Viewing past session — read only' : 'What do you do? (Enter to send)'}
            disabled={inputDisabled}
            rows={4}
            className="flex-1 resize-none bg-void border border-border text-sm text-text-primary placeholder:text-text-muted px-2 py-1.5 focus:outline-none focus:border-neon-cyan/50 disabled:opacity-50 disabled:cursor-not-allowed"
          />
          <button
            onClick={() => void handleSend()}
            disabled={!input.trim() || inputDisabled}
            className="p-2 bg-neon-cyan/10 border border-neon-cyan/30 text-neon-cyan hover:bg-neon-cyan/20 disabled:opacity-30 disabled:cursor-not-allowed transition-colors flex-shrink-0"
            title="Send"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Session history drawer */}
      {activeCampaign && (
        <SessionHistoryDrawer
          open={historyOpen}
          onClose={() => setHistoryOpen(false)}
          campaignId={activeCampaign.id}
        />
      )}
    </div>
  );
}

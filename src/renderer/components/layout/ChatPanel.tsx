import { useEffect, useRef, useState, useCallback, KeyboardEvent } from 'react';
import { MessageSquare, PanelRightClose, PanelRightOpen, ThumbsUp, ThumbsDown, RotateCcw, Send } from 'lucide-react';
import { useChatStore } from '@/state/chatStore';
import { useGMContextStore } from '@/state/gmContextStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useSessionStore } from '@/state/sessionStore';
import { mechanicsDispatcher } from '@/lib/mechanicsDispatcher';
import type { ChatMessage, MechanicsBlock } from '@shared/types/chat';

interface ChatPanelProps {
  width: number;
  collapsed: boolean;
  onToggle: () => void;
}

// ── MechanicsCard ──────────────────────────────────────────────────────────

function MechanicsCard({ block, onApply }: { block: MechanicsBlock; onApply: () => void }) {
  const [applied, setApplied] = useState(false);

  const handleApply = () => {
    mechanicsDispatcher.dispatch(block);
    setApplied(true);
    onApply();
  };

  return (
    <div className="mt-2 border border-neon-cyan/30 bg-void rounded p-2 text-xs font-mono text-text-muted">
      <div className="flex items-center justify-between mb-1">
        <span className="text-neon-cyan text-xs font-bold tracking-wider">MECHANICS</span>
        <button
          onClick={handleApply}
          disabled={applied}
          className={`px-2 py-0.5 rounded text-xs border transition-colors ${
            applied
              ? 'border-text-muted text-text-muted cursor-default'
              : 'border-neon-cyan text-neon-cyan hover:bg-neon-cyan/10'
          }`}
        >
          {applied ? 'Applied' : 'Apply'}
        </button>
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
    const charDelay = Math.max(4, Math.min(20, 3000 / fullContent.length));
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
  const displayText = mechanics ? mechanicsDispatcher.stripFence(displayed) : displayed;

  // Extract RAG citations from metadata
  const citations = message.metadata?.retrieval?.chunks
    ?.filter((c) => c.score > 0.5)
    .slice(0, 3) ?? [];

  return (
    <div className={`flex ${isPlayer ? 'justify-end' : 'justify-start'} mb-3`}>
      <div className={`max-w-[85%] ${isPlayer ? 'items-end' : 'items-start'} flex flex-col`}>
        <div
          className={`rounded px-3 py-2 text-sm text-text-primary whitespace-pre-wrap break-words ${
            isPlayer
              ? 'bg-surface border border-neon-cyan/40 text-right'
              : 'bg-void border border-border'
          }`}
        >
          {displayText}
        </div>

        {citations.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-1">
            {citations.map((c, i) => (
              <span key={i} className="text-xs text-text-muted bg-void border border-border rounded px-1">
                [{c.source_id.replace(/\.[^.]+$/, '')}]
              </span>
            ))}
          </div>
        )}

        {mechanics && (
          <MechanicsCard block={mechanics} onApply={() => {}} />
        )}

        {!isPlayer && (
          <div className="flex gap-1 mt-1 opacity-0 hover:opacity-100 transition-opacity group-hover:opacity-100">
            <button
              onClick={() => onFeedback(message.id, 'up')}
              className="p-1 rounded text-text-muted hover:text-neon-cyan transition-colors"
              title="Good response"
            >
              <ThumbsUp className="w-3 h-3" />
            </button>
            <button
              onClick={() => onFeedback(message.id, 'down')}
              className="p-1 rounded text-text-muted hover:text-red-400 transition-colors"
              title="Bad response"
            >
              <ThumbsDown className="w-3 h-3" />
            </button>
            <button
              onClick={() => onFeedback(message.id, 'regen')}
              className="p-1 rounded text-text-muted hover:text-neon-cyan transition-colors"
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
      <div className="max-w-[85%] bg-void border border-border rounded px-3 py-2 text-sm text-text-primary whitespace-pre-wrap break-words">
        {content}
        <span className="inline-block w-1.5 h-3.5 bg-neon-cyan ml-0.5 animate-pulse align-middle" />
      </div>
    </div>
  );
}

// ── ChatPanel ──────────────────────────────────────────────────────────────

export function ChatPanel({ width, collapsed, onToggle }: ChatPanelProps) {
  const { messages, streamingContent, isStreaming, error, loadHistory, sendMessage, updateFeedback } = useChatStore();
  const { page, data: gmData } = useGMContextStore();
  const { activeCampaign } = useCampaignStore();
  const { currentSession } = useSessionStore();

  const [input, setInput] = useState('');
  // animatingIdRef is written synchronously during render so the new MessageBubble's
  // first render already sees isAnimating=true — preventing the full-content flash.
  const animatingIdRef = useRef<string | null>(null);
  const [, forceRerender] = useState(0);
  const prevStreamingRef = useRef(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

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

  // Register combat handler (reference implementation for mechanicsDispatcher)
  useEffect(() => {
    mechanicsDispatcher.register('combat', (mutations) => {
      // Reference implementation: log mutations; combat store integration in future issue
      console.log('[mechanicsDispatcher:combat] mutations:', mutations);
    });
    mechanicsDispatcher.register('character', (mutations) => {
      console.log('[mechanicsDispatcher:character] mutations:', mutations);
    });
  }, []);

  // Load history on session change
  useEffect(() => {
    if (activeCampaign?.id && currentSession?.id) {
      loadHistory(activeCampaign.id, currentSession.id);
    }
  }, [activeCampaign?.id, currentSession?.id, loadHistory]);

  // Auto-scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent]);

  const handleSend = async () => {
    if (!input.trim() || isStreaming || !activeCampaign?.id || !currentSession?.id) return;
    const text = input.trim();
    setInput('');
    await sendMessage(activeCampaign.id, currentSession.id, text, { page, data: gmData });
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

  if (collapsed) {
    return (
      <div className="flex flex-col items-center border-l border-border bg-surface py-3 px-1">
        <button
          onClick={onToggle}
          className="p-2 rounded hover:bg-void text-text-muted hover:text-neon-cyan transition-colors"
          title="Open chat panel"
        >
          <PanelRightOpen className="w-5 h-5" />
        </button>
      </div>
    );
  }

  const noSession = !activeCampaign || !currentSession;

  return (
    <div
      className="flex flex-col border-l border-border bg-surface"
      style={{ width, minWidth: width, maxWidth: width }}
    >
      {/* Header */}
      <div className="flex items-center justify-between h-12 px-3 border-b border-border flex-shrink-0">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-neon-cyan" />
          <span className="text-sm font-semibold text-neon-cyan tracking-wider">GM CHAT</span>
        </div>
        <button
          onClick={onToggle}
          className="p-1.5 rounded hover:bg-void text-text-muted hover:text-neon-cyan transition-colors"
          title="Close chat panel"
        >
          <PanelRightClose className="w-4 h-4" />
        </button>
      </div>

      {/* Message list */}
      <div className="flex-1 overflow-y-auto p-3">
        {noSession ? (
          <div className="flex flex-col items-center justify-center h-full text-center">
            <MessageSquare className="w-10 h-10 text-text-muted mb-3 opacity-50" />
            <p className="text-sm text-text-muted">Start a session to chat with your GM.</p>
          </div>
        ) : messages.length === 0 && !isStreaming ? (
          <div className="flex flex-col items-center justify-center h-full text-center">
            <MessageSquare className="w-10 h-10 text-text-muted mb-3 opacity-50" />
            <p className="text-sm text-text-muted">What do you do?</p>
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
            placeholder={noSession ? 'Start a session first…' : 'What do you do? (Enter to send)'}
            disabled={noSession || isStreaming}
            rows={2}
            className="flex-1 resize-none rounded bg-void border border-border text-sm text-text-primary placeholder:text-text-muted px-2 py-1.5 focus:outline-none focus:border-neon-cyan/50 disabled:opacity-50 disabled:cursor-not-allowed"
          />
          <button
            onClick={handleSend}
            disabled={!input.trim() || isStreaming || noSession}
            className="p-2 rounded bg-neon-cyan/10 border border-neon-cyan/30 text-neon-cyan hover:bg-neon-cyan/20 disabled:opacity-30 disabled:cursor-not-allowed transition-colors flex-shrink-0"
            title="Send"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

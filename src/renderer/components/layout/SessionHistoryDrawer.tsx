import { useRef, useState, KeyboardEvent } from 'react';
import { X, Pencil, Check, CornerDownLeft, Trash2 } from 'lucide-react';
import { useSessionStore } from '@/state/sessionStore';
import type { Session } from '@shared/types/session';

interface SessionHistoryDrawerProps {
  open: boolean;
  onClose: () => void;
  campaignId: string;
}

function formatSessionLabel(session: Session): string {
  const dateStr = new Date(session.started_at).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric',
  });
  if (session.name) return session.name;
  return dateStr;
}

function formatSessionDate(session: Session): string {
  return new Date(session.started_at).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric',
  });
}

function SessionRow({ session, campaignId, isActive, onResume }: {
  session: Session;
  campaignId: string;
  isActive: boolean;
  onResume: () => void;
}) {
  const { renameSession, setBrowsingSession, resumeSession, deleteSession } = useSessionStore();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  function startEdit(e: React.MouseEvent) {
    e.stopPropagation();
    setDraft(session.name ?? '');
    setEditing(true);
    setTimeout(() => inputRef.current?.select(), 0);
  }

  async function confirmEdit(e?: React.MouseEvent) {
    e?.stopPropagation();
    const trimmed = draft.trim();
    if (trimmed && trimmed !== session.name) {
      await renameSession(campaignId, session.id, trimmed).catch(() => {});
    }
    setEditing(false);
  }

  function cancelEdit(e?: React.MouseEvent) {
    e?.stopPropagation();
    setEditing(false);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') { e.preventDefault(); void confirmEdit(); }
    if (e.key === 'Escape') cancelEdit();
    e.stopPropagation();
  }

  const isEnded = !!session.ended_at;

  return (
    <div
      className={`flex items-center gap-2 px-3 py-2.5 border-b border-border/50 cursor-pointer hover:bg-void/50 transition-colors group ${isActive ? 'border-l-2 border-l-neon-cyan' : ''}`}
      onClick={() => !isActive && setBrowsingSession(session)}
      title={isActive ? 'Current session' : 'View session'}
    >
      <div className="flex-1 min-w-0">
        {editing ? (
          <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
            <input
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              maxLength={100}
              className="flex-1 min-w-0 bg-void border border-neon-cyan/50 rounded px-1.5 py-0.5 text-xs text-text-primary focus:outline-none"
              autoFocus
            />
            <button onClick={(e) => void confirmEdit(e)} className="p-0.5 text-neon-green hover:text-neon-green/80"><Check className="w-3.5 h-3.5" /></button>
            <button onClick={cancelEdit} className="p-0.5 text-text-muted hover:text-red-400"><X className="w-3.5 h-3.5" /></button>
          </div>
        ) : (
          <>
            <span className="text-xs text-text-primary truncate block">{formatSessionLabel(session)}</span>
            <div className="text-xs text-text-muted mt-0.5">{formatSessionDate(session)}</div>
          </>
        )}
      </div>
      {isActive && <span className="text-xs text-neon-cyan/60 shrink-0">active</span>}
      {!isActive && isEnded && !editing && (
        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
          <button
            onClick={(e) => { e.stopPropagation(); void resumeSession(session).then(onResume); }}
            className="p-1 text-text-muted hover:text-neon-green"
            title="Continue this session"
          >
            <CornerDownLeft className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={startEdit}
            className="p-1 text-text-muted hover:text-neon-cyan"
            title="Rename"
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); void deleteSession(campaignId, session.id); }}
            className="p-1 text-text-muted hover:text-red-400"
            title="Delete session"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

export function SessionHistoryDrawer({ open, onClose, campaignId }: SessionHistoryDrawerProps) {
  const { sessionHistory, currentSession } = useSessionStore();

  if (!open) return null;

  return (
    <div className="absolute inset-0 z-20 flex" onClick={onClose}>
      {/* Backdrop */}
      <div className="flex-1 bg-black/40" />
      {/* Drawer */}
      <div
        className="w-[512px] bg-surface border-l border-border flex flex-col shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-3 py-2.5 border-b border-border">
          <span className="text-xs font-semibold text-neon-cyan tracking-wider">SESSION HISTORY</span>
          <button
            onClick={onClose}
            className="p-1 rounded text-text-muted hover:text-neon-cyan transition-colors"
            title="Close"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          {sessionHistory.length === 0 ? (
            <p className="text-xs text-text-muted text-center py-6">No session history.</p>
          ) : (
            sessionHistory.map((session) => (
              <SessionRow
                key={session.id}
                session={session}
                campaignId={campaignId}
                isActive={session.id === currentSession?.id}
                onResume={onClose}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
}

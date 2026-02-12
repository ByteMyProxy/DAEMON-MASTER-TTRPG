import { MessageSquare, PanelRightClose, PanelRightOpen } from 'lucide-react';

interface ChatPanelProps {
  width: number;
  collapsed: boolean;
  onToggle: () => void;
}

export function ChatPanel({ width, collapsed, onToggle }: ChatPanelProps) {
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

  return (
    <div
      className="flex flex-col border-l border-border bg-surface"
      style={{ width, minWidth: width, maxWidth: width }}
    >
      <div className="flex items-center justify-between h-12 px-3 border-b border-border">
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
      <div className="flex-1 overflow-auto p-4 flex flex-col items-center justify-center text-center">
        <MessageSquare className="w-10 h-10 text-text-muted mb-3 opacity-50" />
        <p className="text-sm text-text-muted">
          Chat will be implemented in issue #20
        </p>
      </div>
    </div>
  );
}

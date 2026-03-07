import { useState, useEffect, useCallback } from 'react';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { ChatPanel } from './ChatPanel';
import { ErrorBoundary } from '../ErrorBoundary';
import { useAppStore } from '@/state/appStore';
import { useCampaignStore } from '@/state/campaignStore';

const STORAGE_KEY_WIDTH = 'daemon-master:chat-panel-width';
const STORAGE_KEY_COLLAPSED = 'daemon-master:chat-panel-collapsed';
const STORAGE_KEY_SIDEBAR = 'daemon-master:sidebar-collapsed';
const MIN_WIDTH = 240;
const MAX_WIDTH = 900;
const DEFAULT_WIDTH = 480;
const AUTO_COLLAPSE_BREAKPOINT = 1024;

function parseSavedWidth(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_WIDTH);
    if (raw === null) return DEFAULT_WIDTH;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return DEFAULT_WIDTH;
    return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, parsed));
  } catch {
    return DEFAULT_WIDTH;
  }
}

function parseSavedCollapsed(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY_COLLAPSED) === 'true';
  } catch {
    return false;
  }
}

function parseSavedSidebarCollapsed(): boolean {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_SIDEBAR);
    if (saved === null) return true; // default: collapsed (icon-only)
    return saved === 'true';
  } catch {
    return true;
  }
}

export function Shell({ children }: { children: React.ReactNode }) {
  const [chatWidth, setChatWidth] = useState(parseSavedWidth);
  const [chatCollapsed, setChatCollapsed] = useState(parseSavedCollapsed);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(parseSavedSidebarCollapsed);
  const [isResizing, setIsResizing] = useState(false);
  const checkHealth = useAppStore((s) => s.checkHealth);
  const fetchActiveCampaign = useCampaignStore((s) => s.fetchActiveCampaign);

  // Health check at Shell level
  useEffect(() => {
    checkHealth();
  }, [checkHealth]);

  // Ensure active campaign is loaded on any page (not just DashboardPage).
  // Without this, page refresh on non-dashboard routes leaves activeCampaign null
  // and ChatPanel never restores the active session.
  useEffect(() => {
    void fetchActiveCampaign();
  }, [fetchActiveCampaign]);

  // Auto-collapse below breakpoint
  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth < AUTO_COLLAPSE_BREAKPOINT) {
        setChatCollapsed(true);
        setSidebarCollapsed(true);
      }
    };
    window.addEventListener('resize', handleResize);
    handleResize(); // Check on mount
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Persist width to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_WIDTH, String(chatWidth));
    } catch {}
  }, [chatWidth]);

  // Toggle chat panel collapse (user-initiated, persisted)
  const handleToggleCollapsed = useCallback(() => {
    setChatCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STORAGE_KEY_COLLAPSED, String(next));
      } catch {}
      return next;
    });
  }, []);

  // Toggle sidebar collapse (user-initiated, persisted)
  const handleToggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STORAGE_KEY_SIDEBAR, String(next));
      } catch {}
      return next;
    });
  }, []);

  // Drag resize handlers (document-level listeners)
  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsResizing(true);
    const startX = e.clientX;
    const startWidth = chatWidth;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const delta = startX - moveEvent.clientX;
      const newWidth = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + delta));
      setChatWidth(newWidth);
    };

    const handleMouseUp = () => {
      setIsResizing(false);
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, [chatWidth]);

  return (
    <div className="flex h-screen bg-void">
      <Sidebar collapsed={sidebarCollapsed} onToggle={handleToggleSidebar} />
      <div className="flex flex-col flex-1 overflow-hidden">
        <Header />
        <main className="flex-1 overflow-auto p-6">
          <ErrorBoundary>
            {children}
          </ErrorBoundary>
        </main>
      </div>
      {!chatCollapsed && (
        <div
          className="resize-handle"
          onMouseDown={handleResizeStart}
        />
      )}
      <ChatPanel
        width={chatWidth}
        collapsed={chatCollapsed}
        onToggle={handleToggleCollapsed}
      />
    </div>
  );
}

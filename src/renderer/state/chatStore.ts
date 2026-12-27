import { create } from 'zustand';
import type { ChatMessage, MessageFeedback } from '@shared/types/chat';
import { markDispatched } from '@/lib/chatDispatch';
import { isOtherCampaign, onCampaignChange } from './activeCampaign';
import { useSessionStore } from './sessionStore';

interface ChatState {
  messages: ChatMessage[];
  streamingContent: string;
  isStreaming: boolean;
  error: string | null;
  /** Id of the assistant message the last `sendMessage` committed; null from stream start and after a failure. */
  lastCommittedId: string | null;

  loadHistory: (campaignId: string, sessionId: string) => Promise<void>;
  sendMessage: (
    campaignId: string,
    sessionId: string,
    content: string,
    gmContextSlice: Record<string, Record<string, unknown>>,
  ) => Promise<void>;
  /** #788: a message the server wrote by itself, new or changed (the same id). It never dispatches a fence. */
  receiveMessage: (campaignId: string, message: ChatMessage) => void;
  updateFeedback: (campaignId: string, messageId: string, feedback: Partial<MessageFeedback>) => Promise<void>;
  clearMessages: () => void;
}

/** Counts the messages sent: an older reply that is still streaming never ends the wait for a newer one (#742). */
let newestSend = 0;

export const useChatStore = create<ChatState>((set, get) => ({
  messages: [],
  streamingContent: '',
  isStreaming: false,
  error: null,
  lastCommittedId: null,

  loadHistory: async (campaignId: string, sessionId: string) => {
    try {
      const res = await fetch(`/api/chat/${campaignId}/messages?session_id=${encodeURIComponent(sessionId)}`);
      if (!res.ok) throw new Error(`Failed to load history: ${res.status}`);
      const data = await res.json() as { messages: ChatMessage[] };
      // Stored history never dispatches its fences (epic #478 audit).
      markDispatched(data.messages.map((m) => m.id));
      if (isOtherCampaign(campaignId)) return;
      set({ messages: data.messages, error: null });
    } catch (err) {
      if (isOtherCampaign(campaignId)) return;
      set({ error: err instanceof Error ? err.message : 'Failed to load chat history' });
    }
  },

  sendMessage: async (campaignId, sessionId, content, gmContextSlice) => {
    const send = ++newestSend;
    const ended = () => (send === newestSend ? { isStreaming: false, streamingContent: '' } : {});
    set({ isStreaming: true, streamingContent: '', error: null, lastCommittedId: null });

    // Optimistically append the player message
    const playerMsg: ChatMessage = {
      id: `optimistic-${Date.now()}`,
      campaign_id: campaignId,
      session_id: sessionId,
      role: 'player',
      content,
      created_at: new Date().toISOString(),
    };
    set((state) => ({ messages: [...state.messages, playerMsg] }));

    try {
      const res = await fetch(`/api/chat/${campaignId}/message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId, content, gm_context: gmContextSlice }),
      });

      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({})) as { error?: string; message?: string };
        throw new Error(err.error ?? err.message ?? `Chat request failed: ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let fullContent = '';
      let messageId: string | null = null;
      let buf = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          let event: { type: string; text?: string; messageId?: string; message?: string } | null = null;
          try {
            event = JSON.parse(line.slice(6));
          } catch { continue; } // skip malformed JSON only
          if (!event) continue;
          if (event.type === 'chunk' && event.text) {
            fullContent += event.text;
            if (send === newestSend && !isOtherCampaign(campaignId)) set({ streamingContent: fullContent });
          } else if (event.type === 'done') {
            messageId = event.messageId ?? null;
          } else if (event.type === 'error') {
            // Server-side stream error — propagate so the outer catch handles it visibly
            throw new Error(event.message ?? 'GM response failed');
          }
        }
      }

      // The player has moved to another campaign: the reply is stored on the server and shows in its own chat.
      if (isOtherCampaign(campaignId)) return;
      // Commit the streamed assistant message to the messages array
      const assistantMsg: ChatMessage = {
        id: messageId ?? `streamed-${Date.now()}`,
        campaign_id: campaignId,
        session_id: sessionId,
        role: 'assistant',
        content: fullContent,
        created_at: new Date().toISOString(),
      };

      set((state) => ({
        // Reading the chat again after a switch may have brought the stored reply already
        messages: [...state.messages.filter((m) => m.id !== assistantMsg.id), assistantMsg],
        ...ended(),
        lastCommittedId: assistantMsg.id,
      }));
    } catch (err) {
      if (isOtherCampaign(campaignId)) return;
      set({
        ...ended(),
        lastCommittedId: null,
        error: err instanceof Error ? err.message : 'Chat failed',
      });
    }
  },

  receiveMessage: (campaignId, message) => {
    markDispatched([message.id]);
    const { browsingSession, currentSession } = useSessionStore.getState();
    const open = browsingSession ?? currentSession;
    if (isOtherCampaign(campaignId) || open?.id !== message.session_id) return; // it is read with its own session
    set(({ messages }) => ({
      messages: messages.some((m) => m.id === message.id) ? messages.map((m) => (m.id === message.id ? message : m)) : [...messages, message],
    }));
  },

  updateFeedback: async (campaignId, messageId, feedback) => {
    try {
      await fetch(`/api/chat/${campaignId}/messages/${messageId}/feedback`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(feedback),
      });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to update feedback' });
    }
  },

  clearMessages: () => set({ messages: [], streamingContent: '', isStreaming: false, error: null, lastCommittedId: null }),
}));

// #742: also with the chat window closed, or the next campaign's chat would wait for the old one's reply.
onCampaignChange(() => { useChatStore.getState().clearMessages(); });

// Found while checking #498: after a campaign switch the chat kept the old campaign's session and wrote into it.
import { it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn() } };
});

import { apiClient } from '@/lib/api';
import { useCampaignStore } from './campaignStore';
import { useChatStore } from './chatStore';
import { useSessionStore } from './sessionStore';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const activate = (id: string) => useCampaignStore.setState({ activeCampaign: { id } as never });
const session = (campaign: string) => ({ id: `s-${campaign}`, campaign_id: campaign, started_at: new Date().toISOString() });

beforeEach(() => {
  useCampaignStore.setState({ activeCampaign: null });
  useSessionStore.getState().clearSession();
  useChatStore.getState().clearMessages();
});

it('a campaign switch drops the session; the same campaign read again keeps it', () => {
  activate(A);
  useSessionStore.setState({ currentSession: session(A) as never });
  activate(A);
  expect(useSessionStore.getState().currentSession?.id).toBe(`s-${A}`);
  activate(B);
  expect(useSessionStore.getState().currentSession).toBeNull();
});

it('a session answer for the campaign left behind changes nothing, and does not stand in for the new one', async () => {
  const answers = new Map<string, () => void>();
  vi.mocked(apiClient.get).mockImplementation((url: string) =>
    new Promise((ok) => { const id = url.split('/').pop()!; answers.set(id, () => ok(session(id) as never)); }) as never);
  activate(A);
  const first = useSessionStore.getState().fetchActiveSession(A);
  activate(B);
  const second = useSessionStore.getState().fetchActiveSession(B);
  answers.get(B)!();
  await second;
  answers.get(A)!();
  await first;
  expect(useSessionStore.getState().currentSession?.id).toBe(`s-${B}`);
});

it('starting, resuming or ending a session answered after the switch leaves the new campaign\'s session alone', async () => {
  const store = useSessionStore.getState();
  for (const act of [
    () => store.startSession(A),
    () => store.resumeSession(session(A) as never),
    () => store.endSession(`s-${A}`),
  ]) {
    let release: () => void = () => {};
    vi.mocked(apiClient.post).mockImplementationOnce((() => new Promise((ok) => { release = () => ok(session(A)); })) as never);
    activate(A);
    const done = act();
    activate(B);
    useSessionStore.setState({ currentSession: session(B) as never });
    release();
    await done;
    expect(useSessionStore.getState().currentSession?.id).toBe(`s-${B}`);
  }
});

it('a reply that ends after the switch is not added to the other campaign\'s chat', async () => {
  let release: () => void = () => {};
  const body = new ReadableStream({
    start(c) {
      release = () => {
        c.enqueue(new TextEncoder().encode('data: {"type":"chunk","text":"[EXAMPLE]"}\n\ndata: {"type":"done","messageId":"m1"}\n\n'));
        c.close();
      };
    },
  });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body)));
  activate(A);
  const sent = useChatStore.getState().sendMessage(A, `s-${A}`, 'hello', {});
  activate(B);
  useChatStore.getState().clearMessages();
  release();
  await sent;
  expect(useChatStore.getState()).toMatchObject({ messages: [], streamingContent: '', isStreaming: false, lastCommittedId: null });
  vi.unstubAllGlobals();
});

// #25: the people, places and corporations of the player's books, with a search over them and the books' text.
// Book and model text is rendered as React text only.
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Globe, Map as MapIcon, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getWorldEntry, listWorld, searchWorld } from '@/lib/api';
import { displayNameFor } from '@/lib/sourcebookRegistry';
import { useGMContextStore } from '@/state/gmContextStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useWorldStore } from '@/state/worldStore';
import type { WorldEntry, WorldListResponse, WorldPassage, WorldSearchResponse, WorldSummary, WorldType } from '@shared/world/entries';
import { errorText, FACT_NAMES, readingText, TYPE_NAMES, TYPE_TABS } from './worldText';

/** Typing never comes near the server's limit of 60 searches a minute. */
const SEARCH_DEBOUNCE_MS = 400;
const RELOAD_WHILE_READING_MS = 30_000;

interface WorldPageProps {
  npcName?: string;
  entityId?: string;
  /** Changes with every link that is pressed, so the same link works again. */
  opened?: string;
}

const pageText = (book: string, page: number | null): string => `${displayNameFor(book)}${page === null ? '' : ` · PDF p.${page}`}`;

export function WorldPage({ npcName, entityId, opened }: WorldPageProps) {
  const openWindow = useWindowManagerStore((s) => s.openWindow);
  const [type, setType] = useState<WorldType | undefined>(undefined);
  const [documentId, setDocumentId] = useState('');
  const [query, setQuery] = useState(npcName ?? '');
  const [search, setSearch] = useState((npcName ?? '').trim());
  const [list, setList] = useState<WorldListResponse | null>(null);
  const [found, setFound] = useState<WorldSearchResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [selected, setSelected] = useState<string | null>(entityId ?? null);
  const [passage, setPassage] = useState<WorldPassage | null>(null);
  const [detail, setDetail] = useState<WorldEntry | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  /** Raised with every new list, so a late "Load more" is dropped. */
  const listNo = useRef(0);

  useEffect(() => {
    if (entityId) { setSelected(entityId); setPassage(null); }
    if (npcName) { setQuery(npcName); setSearch(npcName.trim()); setSelected(null); setPassage(null); }
  }, [entityId, npcName, opened]);

  useEffect(() => {
    const t = setTimeout(() => setSearch(query.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);

  const filter = { type, documentId: documentId || undefined };

  // The list also carries the books and what is still unread, so it is read next to a search too.
  useEffect(() => {
    const ac = new AbortController();
    listNo.current += 1;
    setLoading(true);
    setError(null);
    Promise.all([listWorld(filter, 0, ac.signal), search ? searchWorld(search, filter, ac.signal) : null])
      .then(([l, f]) => {
        if (ac.signal.aborted) return;
        setList(l);
        setFound(f);
        void useWorldStore.getState().load();
      })
      .catch((err: unknown) => { if (!ac.signal.aborted) setError(errorText(err, 'the entries')); })
      .finally(() => { if (!ac.signal.aborted) setLoading(false); });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `filter` is made of the two values below
  }, [type, documentId, search, reloadKey]);

  // While the books are being read the numbers move. Only a list nobody has gone further down in is read again.
  const unread = (list?.reading.parts_left ?? 0) > 0 && list?.reading.state === 'reading';
  const untouched = !search && !loadingMore && (list?.entries.length ?? 0) <= 200;
  useEffect(() => {
    if (!unread || !untouched) return;
    const t = setInterval(() => setReloadKey((k) => k + 1), RELOAD_WHILE_READING_MS);
    return () => clearInterval(t);
  }, [unread, untouched]);

  useEffect(() => {
    setDetail(null);
    setDetailError(null);
    if (!selected) return;
    const ac = new AbortController();
    getWorldEntry(selected, ac.signal)
      .then((d) => { if (!ac.signal.aborted) setDetail(d); })
      .catch(() => { if (!ac.signal.aborted) setDetailError('This entry could not be loaded. It may be gone because its book was changed.'); });
    return () => ac.abort();
  }, [selected]);

  // What the GM is told: the server takes name and text from its own entry by the id.
  useEffect(() => {
    const { registerContext, unregisterContext } = useGMContextStore.getState();
    if (!detail && !search) { unregisterContext('world'); return; }
    registerContext('world', {
      ...(detail && { browsedEntity: { id: detail.id, name: detail.name, type: detail.type, description: detail.description } }),
      ...(search && { lastSearch: search }),
    });
  }, [detail, search]);
  useEffect(() => () => useGMContextStore.getState().unregisterContext('world'), []);

  const loadMore = async (): Promise<void> => {
    if (!list) return;
    const no = listNo.current;
    setLoadingMore(true);
    try {
      const next = await listWorld(filter, list.entries.length);
      if (no !== listNo.current) return;
      const have = new Set(list.entries.map((e) => e.id));
      setList({ ...next, entries: [...list.entries, ...next.entries.filter((e) => !have.has(e.id))] });
    } catch (err) {
      if (no === listNo.current) setError(errorText(err, 'more entries'));
    } finally {
      setLoadingMore(false);
    }
  };

  const showing = search ? found?.entries ?? [] : list?.entries ?? [];
  const reading = list ? readingText(list.reading) : null;
  const open = selected !== null || passage !== null;
  const choose = (id: string): void => { setPassage(null); setSelected(id); };

  return (
    <div className="@container p-4 h-full flex flex-col gap-3 overflow-hidden">
      <div className="flex items-center gap-3">
        <h2 className="text-xl font-bold text-text flex items-center gap-2">
          <Globe className="h-5 w-5 text-neon-cyan" />
          World Knowledge
        </h2>
        <Button variant="outline" size="sm" className="ml-auto" onClick={() => openWindow('maps')}>
          <MapIcon />
          Location Maps
        </Button>
        <button
          type="button"
          onClick={() => setReloadKey((k) => k + 1)}
          className="text-text-muted hover:text-neon-cyan transition-colors"
          aria-label="Reload entries"
          title="Reload entries"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Kind of entry" className="flex">
          {TYPE_TABS.map((t) => (
            <button
              key={t.label}
              type="button"
              aria-pressed={type === t.type}
              onClick={() => setType(t.type)}
              className={`px-3 py-1 text-xs border border-border -ml-px first:ml-0 transition-colors ${
                type === t.type ? 'bg-neon-cyan/15 text-neon-cyan' : 'text-text hover:bg-neon-cyan/5'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <select
          value={documentId}
          onChange={(e) => setDocumentId(e.target.value)}
          aria-label="Sourcebook"
          className="max-w-56 border border-border bg-surface pl-2 pr-8 py-1 text-xs text-text"
        >
          <option value="">All sourcebooks</option>
          {(list?.books ?? []).map((b) => (
            <option key={b.document_id} value={b.document_id}>{`${displayNameFor(b.book)} (${b.count})`}</option>
          ))}
        </select>
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search entries and book text"
          aria-label="Search entries and book text"
          maxLength={200}
          className="flex-1 min-w-48"
        />
      </div>

      {reading && <p role="status" className="text-xs text-text-muted">{reading}</p>}

      <div className="flex-1 min-h-0 flex gap-4">
        <div className={`w-full @xl:w-72 @xl:shrink-0 @xl:block overflow-y-auto border border-border bg-surface-raised ${open ? 'hidden' : ''}`}>
          {error && <p role="alert" className="p-3 text-xs text-red-400">{error}</p>}
          {showing.length > 0 && (
            <ul aria-label="Entries">
              {showing.map((e) => <Row key={e.id} entry={e} selected={selected === e.id} onChoose={() => choose(e.id)} />)}
            </ul>
          )}
          {!search && list && list.entries.length < list.total && (
            <button type="button" disabled={loadingMore || loading} onClick={() => { void loadMore(); }} className="w-full p-2 text-xs text-neon-cyan hover:bg-neon-cyan/5 disabled:opacity-50">
              {loadingMore ? 'Loading...' : `Load more (${list.entries.length} of ${list.total})`}
            </button>
          )}
          {search && found && found.passages.length > 0 && (
            <section>
              <h3 className="px-3 pt-3 pb-1 text-xs font-semibold text-neon-cyan/80 uppercase tracking-wider border-b border-border">From the books</h3>
              <ul aria-label="Book passages">
                {found.passages.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => { setSelected(null); setPassage(p); }}
                      className={`w-full text-left px-3 py-1.5 transition-colors ${passage?.id === p.id ? 'bg-neon-cyan/15' : 'hover:bg-neon-cyan/5'}`}
                    >
                      <span className="text-xs text-text line-clamp-2">{p.text}</span>
                      <span className="block text-[11px] text-text-muted">{pageText(p.book, p.page)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {!error && loading && showing.length === 0 && <p className="p-3 text-xs text-text-muted">Loading entries...</p>}
          {!error && !loading && showing.length === 0 && !(search && found && found.passages.length > 0) && (
            <p className="p-3 text-sm text-text-muted">
              {search
                ? 'Nothing in your books matches this search.'
                : reading
                  ? 'No entries here yet.'
                  : 'No entries. They come from the sourcebooks you import.'}
            </p>
          )}
        </div>

        <div className={`flex-1 min-w-0 overflow-y-auto border border-border bg-surface-raised p-4 @xl:block ${open ? '' : 'hidden'}`}>
          {open && (
            <button type="button" onClick={() => { setSelected(null); setPassage(null); }} className="@xl:hidden mb-3 flex items-center gap-1 text-xs text-neon-cyan">
              <ArrowLeft className="h-3 w-3" /> Back to the list
            </button>
          )}
          {passage ? (
            <div className="space-y-2">
              {passage.section && <h3 className="text-lg font-semibold text-text">{passage.section}</h3>}
              <p className="text-xs text-text-muted">{pageText(passage.book, passage.page)}</p>
              <p className="text-sm text-text">{passage.text}</p>
            </div>
          ) : !selected ? (
            <p className="text-sm text-text-muted">Choose an entry to read about it.</p>
          ) : detailError ? (
            <p role="alert" className="text-xs text-red-400">{detailError}</p>
          ) : !detail ? (
            <p className="text-xs text-text-muted">Loading entry...</p>
          ) : (
            <Detail entry={detail} />
          )}
        </div>
      </div>
    </div>
  );
}

function Row({ entry, selected, onChoose }: { entry: WorldSummary; selected: boolean; onChoose: () => void }) {
  return (
    <li>
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={onChoose}
        className={`w-full text-left px-3 py-1.5 transition-colors ${selected ? 'bg-neon-cyan/15 text-neon-cyan' : 'text-text hover:bg-neon-cyan/5'}`}
      >
        <span className="block text-sm">{entry.name}</span>
        <span className="block text-[11px] text-text-muted">{TYPE_NAMES[entry.type]} · {pageText(entry.book, entry.page)}</span>
      </button>
    </li>
  );
}

function Detail({ entry }: { entry: WorldEntry }) {
  const facts = Object.entries(entry.facts).filter(([k]) => FACT_NAMES.has(k));
  return (
    <article className="space-y-4">
      <div>
        <h3 className="text-lg font-semibold text-text">{entry.name}</h3>
        <p className="text-xs text-text-muted">{TYPE_NAMES[entry.type]} · {pageText(entry.book, entry.page)}</p>
      </div>
      <p className="text-sm text-text">{entry.description}</p>
      {facts.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          {facts.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-text-muted">{FACT_NAMES.get(k)}</dt>
              <dd className="text-text">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {entry.excerpts.length > 0 && (
        <section>
          <h4 className="text-xs font-semibold text-neon-cyan/80 uppercase tracking-wider border-b border-border pb-1.5 mb-2">In the book</h4>
          <ul className="space-y-3">
            {entry.excerpts.map((x, i) => (
              <li key={i}>
                <blockquote className="text-sm text-text">{x.text}</blockquote>
                <p className="text-[11px] text-text-muted">{x.page === null ? displayNameFor(entry.book) : `PDF p.${x.page}`}</p>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[11px] text-text-muted">The summary above was written by the AI from these passages. The book counts.</p>
        </section>
      )}
    </article>
  );
}

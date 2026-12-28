import { useState, useEffect, useRef, useCallback } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { GM_MARKDOWN_COMPONENTS } from '@/lib/markdownComponents'
import { apiClient } from '@/lib/api'
import { restoredSince } from '@/state/restoreRevisionStore'

interface Props {
  campaignId: string
}

const PAGE_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9 _-]{0,99}$/

export function GeneralJournalTab({ campaignId }: Props) {
  const [pages, setPages] = useState<Record<string, string>>({})
  const [selectedPage, setSelectedPage] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [newPageName, setNewPageName] = useState('')
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(false)
  const [preview, setPreview] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!campaignId) return
    setLoading(true)
    void apiClient.get<{ pages: Record<string, string> }>(`/api/netrunning/${campaignId}/journal`)
      .then((data) => {
        setPages(data.pages)
        const keys = Object.keys(data.pages)
        if (keys.length > 0 && !selectedPage) setSelectedPage(keys[0])
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignId])

  useEffect(() => {
    if (selectedPage && pages[selectedPage] !== undefined) {
      setDraft(pages[selectedPage])
    }
  }, [selectedPage, pages])

  const saveContent = useCallback((pageName: string, content: string) => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    const restored = restoredSince()
    debounceRef.current = setTimeout(() => {
      if (restored()) return
      setSaving(true)
      void apiClient.patch(`/api/netrunning/${campaignId}/journal/${encodeURIComponent(pageName)}`, { content })
        .finally(() => setSaving(false))
    }, 500)
  }, [campaignId])

  const handleDraftChange = (value: string) => {
    setDraft(value)
    if (selectedPage) {
      setPages((prev) => ({ ...prev, [selectedPage]: value }))
      saveContent(selectedPage, value)
    }
  }

  const handleAddPage = () => {
    const name = newPageName.trim()
    if (!name || !PAGE_NAME_REGEX.test(name) || pages[name] !== undefined) return
    setPages((prev) => ({ ...prev, [name]: '' }))
    setSelectedPage(name)
    setNewPageName('')
    void apiClient.patch(`/api/netrunning/${campaignId}/journal/${encodeURIComponent(name)}`, { content: '' })
  }

  const handleDeletePage = (name: string) => {
    const updated = { ...pages }
    delete updated[name]
    setPages(updated)
    if (selectedPage === name) {
      const keys = Object.keys(updated)
      setSelectedPage(keys.length > 0 ? keys[0] : null)
    }
    void apiClient.delete(`/api/netrunning/${campaignId}/journal/${encodeURIComponent(name)}`)
  }

  const pageNames = Object.keys(pages)

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left sidebar */}
      <div className="w-44 shrink-0 border-r border-zinc-700 flex flex-col bg-zinc-900">
        {loading && <div className="p-3 text-xs text-zinc-500">Loading…</div>}
        <div className="flex-1 overflow-y-auto">
          {pageNames.map((name) => (
            <div
              key={name}
              className={`group flex items-center justify-between px-3 py-2 border-b border-zinc-800 hover:bg-zinc-800 cursor-pointer ${
                selectedPage === name ? 'bg-zinc-800 border-l-2 border-l-cyan-500' : ''
              }`}
              onClick={() => setSelectedPage(name)}
            >
              <span className="text-xs font-mono text-zinc-200 truncate">{name}</span>
              <button
                className="opacity-0 group-hover:opacity-100 w-5 h-5 flex items-center justify-center rounded-sm text-zinc-500 hover:bg-red-500/20 hover:text-red-400 transition-colors shrink-0"
                onClick={(e) => { e.stopPropagation(); handleDeletePage(name) }}
                title="Delete page"
              >
                ×
              </button>
            </div>
          ))}
        </div>
        {/* New page input */}
        <div className="p-2 border-t border-zinc-700">
          <input
            className="w-full bg-zinc-800 border border-zinc-600 rounded px-2 py-1 text-xs font-mono text-zinc-200 focus:outline-none focus:border-cyan-600"
            placeholder="New page…"
            value={newPageName}
            onChange={(e) => setNewPageName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleAddPage() }}
          />
        </div>
      </div>

      {/* Editor area */}
      <div className="flex-1 flex flex-col overflow-hidden bg-zinc-950">
        {!selectedPage && (
          <div className="flex-1 flex items-center justify-center text-sm text-zinc-600 italic">
            {pageNames.length === 0 ? 'No pages yet — add one above' : 'Select a page'}
          </div>
        )}
        {selectedPage && (
          <>
            <div className="flex items-center justify-between px-3 py-2 border-b border-zinc-700 bg-zinc-900">
              <span className="text-xs font-mono text-zinc-300">{selectedPage}</span>
              <div className="flex items-center gap-2">
                {saving && <span className="text-xs text-zinc-500">Saving…</span>}
                <button
                  className={`text-xs px-2 py-0.5 rounded transition-colors ${preview ? 'bg-cyan-800 text-cyan-200' : 'bg-zinc-700 text-zinc-300 hover:bg-zinc-600'}`}
                  onClick={() => setPreview((p) => !p)}
                >
                  {preview ? 'Edit' : 'Preview'}
                </button>
              </div>
            </div>
            {preview ? (
              <div className="flex-1 overflow-y-auto p-4 text-sm text-zinc-200">
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={GM_MARKDOWN_COMPONENTS}>{draft}</ReactMarkdown>
              </div>
            ) : (
              <textarea
                className="flex-1 bg-zinc-950 text-zinc-200 text-sm font-mono p-4 resize-none focus:outline-none"
                placeholder="Write in markdown…"
                value={draft}
                onChange={(e) => handleDraftChange(e.target.value)}
              />
            )}
          </>
        )}
      </div>
    </div>
  )
}

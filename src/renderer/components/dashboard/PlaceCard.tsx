import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { placeText } from '@/lib/gmPlace';
import { usePlaceStore } from '@/state/placeStore';
import { PLACE_LIMITS, THREAT_RATINGS, type ThreatRating } from '@shared/rules/places';

function RatingSelect({ label, value, none, disabled, onChange }: { label: string; value: ThreatRating | ''; none: string; disabled: boolean; onChange: (rating: ThreatRating | '') => void }) {
  return (
    <select
      aria-label={label}
      className="border border-border bg-surface px-2 py-1 text-sm text-text"
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as ThreatRating | '')}
    >
      <option value="">{none}</option>
      {THREAT_RATINGS.map((r) => <option key={r} value={r}>{r}</option>)}
    </select>
  );
}

/** #636: where the character is, and the Threat Rating of the places of the active campaign. Give it the campaign's id as its key, so a typed name never moves to another campaign. */
export function PlaceCard() {
  const { campaignId, view, unread, saving, error, load, change, remove } = usePlaceStore();
  const [name, setName] = useState('');
  const [rating, setRating] = useState<ThreatRating | ''>('');
  const current = view?.places.find((p) => p.name === view.current);

  async function goThere() {
    if (await change({ name, ...(rating ? { threat_rating: rating } : {}), here: true })) {
      setName('');
      setRating('');
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Where you are</CardTitle>
        <p className="text-xs text-text-muted mt-1">The GM reads the place and its Threat Rating with every message. What the ratings mean: Core Rulebook, PDF p.298.</p>
      </CardHeader>
      <CardContent className="space-y-3">
        {unread && (
          <p role="status" className="flex items-center gap-2 text-xs text-danger">
            The places could not be read.
            <Button size="sm" variant="outline" onClick={() => { if (campaignId) void load(campaignId); }}>Try again</Button>
          </p>
        )}
        {view && (
          <>
            <p data-current className="text-sm text-text break-words">{current ? placeText(current) : 'Nobody has said yet'}</p>
            <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void goThere(); }}>
              <Input
                className="min-w-40 flex-1" aria-label="Name of the place" placeholder="A place or area" maxLength={PLACE_LIMITS.name}
                value={name} disabled={saving} onChange={(e) => setName(e.target.value)}
              />
              <RatingSelect label="Threat Rating of the place" value={rating} none="Rating..." disabled={saving} onChange={setRating} />
              <Button type="submit" size="sm" aria-label="Go there" disabled={saving || name.trim() === ''}>Go there</Button>
            </form>
            {error && <p role="alert" className="text-xs text-danger">{error}</p>}
            {view.places.length > 0 && (
              <ul aria-label="Known places" className="max-h-64 space-y-2 overflow-y-auto">
                {view.places.map((p) => (
                  <li key={p.name} className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1 break-words text-text">
                      {p.name}{p.danger && <span className="text-xs text-text-muted"> · danger: {p.danger}</span>}
                    </span>
                    <RatingSelect
                      label={`Threat Rating of ${p.name}`} value={p.threat_rating ?? ''} none="Not rated" disabled={saving}
                      onChange={(r) => { void change({ name: p.name, threat_rating: r || null, here: false }); }}
                    />
                    {p.name !== view.current && <Button size="sm" variant="outline" aria-label={`Go to ${p.name}`} disabled={saving} onClick={() => { void change({ name: p.name, here: true }); }}>Go there</Button>}
                    <Button size="sm" variant="ghost" aria-label={`Remove ${p.name}`} disabled={saving} onClick={() => { void remove(p.name); }}>Remove</Button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

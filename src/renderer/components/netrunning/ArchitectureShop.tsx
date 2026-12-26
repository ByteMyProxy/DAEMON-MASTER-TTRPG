import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis'
import { useGmControlled } from '@/components/character/GmControl'
import { useEffect, useMemo, useState } from 'react'
import { apiClient } from '@/lib/api'
import { CatalogNotice } from '@/components/catalog/CatalogNotice'
import { catalogAvailability } from '@/components/catalog/catalogAvailability'
import { useCatalogStore } from '@/state/catalogStore'
import { useNetrunningStore } from '@/state/netrunningStore'
import { getAmmunition, getNetArchitecture, getNetrunnerPrograms, getWeapons } from '@shared/data/GameDataLoader'
import {
  MAX_SHOP_FLOORS, MAX_SHOP_ICE, SHOP_ERRORS, SHOP_FLOOR_TYPES, SHOP_LABELS, quoteArchitecture, readShopPrices, shopDemons, shopIce,
  type ShopFloor, type ShopFloorType,
} from '@shared/netrunning/architecturePrice'
import { plainText } from '@shared/netrunning/abilities'
import { isDefenseRow, loadoutOptions, readDefenseRow } from '@shared/netrunning/defenseStats'

const FIELD = 'bg-[#030810] border border-[#152233] rounded-sm px-1.5 py-1 text-[#D4EEF8] focus:border-[#1E3D5C] focus:outline-none'
/** A name that is only spaces or markup is no name: the server would refuse the whole design for it. */
const withoutBlankName = (floor: ShopFloor): ShopFloor => {
  if (floor.name === undefined || plainText(floor.name, 100) !== '') return floor
  const { name: _blank, ...rest } = floor
  return rest
}
const SMALL_BUTTON = 'px-1.5 py-1 rounded-sm border border-[#152233] text-[#8BBFD4] hover:border-[#00BFFF] disabled:opacity-30 disabled:cursor-not-allowed'
const eb = (n: number) => `${n.toLocaleString('en-US')}eb`

/** #585: a NET Architecture of the character's own, floor by floor, at the prices of the imported rulebook (Core PDF p.218-219). */
export function ArchitectureShop({ campaignId, characterId, onBought }: { campaignId: string; characterId: string | null | undefined; onBought: (name: string) => void }) {
  const buyArchitecture = useNetrunningStore((s) => s.buyArchitecture)
  const taken = useNetrunningStore((s) => s.architectureList)
  const loading = useNetrunningStore((s) => s.loading)
  const status = useCatalogStore((s) => s.status)
  const version = useCatalogStore((s) => s.snapshotVersion)
  const { prices, catalog, ice, demons, defenses } = useMemo(() => {
    const rows = getNetArchitecture()
    const programs = getNetrunnerPrograms()
    const arms = { weapons: getWeapons(), ammunition: getAmmunition() }
    const prices = readShopPrices(rows)
    return {
      prices, catalog: { programs, rows, arms }, ice: shopIce(programs), demons: shopDemons(programs),
      defenses: rows.filter(isDefenseRow).filter((r) => prices?.defense.has(readDefenseRow(r).counter_dv ?? NaN)).map((r) => ({ name: r.name, cost: prices!.defense.get(readDefenseRow(r).counter_dv!)!, ...loadoutOptions(r, arms) })),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- version invalidates the catalog reads
  }, [version])
  const least = prices ? Math.min(...prices.bands.map((b) => b.min_floors)) : 0
  const most = prices ? Math.min(MAX_SHOP_FLOORS, Math.max(...prices.bands.map((b) => b.max_floors))) : 0

  const [name, setName] = useState('')
  const [design, setDesign] = useState<ShopFloor[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const [reads, setReads] = useState(0)
  const [money, setMoney] = useState<{ id: string; balance: number } | null>(null)
  useEffect(() => {
    if (!characterId) return
    let cancelled = false
    apiClient.get<{ balance: number }>(`/api/inventory/${encodeURIComponent(characterId)}/balance`)
      .then(({ balance }) => { if (!cancelled) setMoney({ id: characterId, balance }) })
      .catch(() => { if (!cancelled) setMoney(null) })
    return () => { cancelled = true }
  }, [characterId, reads])
  const balance = money !== null && money.id === characterId ? money.balance : null

  // The smallest Architecture on sale until the player changes something
  const floors: ShopFloor[] = design.length > 0 ? design : Array.from({ length: least }, () => ({ type: 'empty' }))
  const change = (next: ShopFloor[]) => { setMessage(null); setDesign(next) }
  const setFloor = (at: number, floor: ShopFloor) => change(floors.map((f, i) => (i === at ? floor : f)))

  const dvs = prices ? [...prices.feature.keys()].sort((a, b) => a - b) : []
  const blank = (type: ShopFloorType): ShopFloor =>
    type === 'empty' ? { type } : type === 'ice' ? { type, names: ice.slice(0, 1).map((p) => p.name) }
    : type === 'demon' ? { type, name: demons[0]?.name } : { type, dv: dvs[0] }

  const quote = prices ? quoteArchitecture(floors, prices, catalog) : { problem: SHOP_ERRORS.NO_PRICES }
  const gmControlled = useGmControlled(campaignId) // #557
  const slug = name.trim().replace(/ /g, '_')
  const reason = gmControlled ? CONTROL_ERRORS.GM : !characterId ? SHOP_ERRORS.NO_CHARACTER
    : 'problem' in quote ? quote.problem
    : !/^[a-zA-Z0-9_-]{1,100}$/.test(slug) ? 'Give it a name of letters, digits, spaces, - and _'
    : taken.some((a) => a.name === slug) ? SHOP_ERRORS.NAME_TAKEN
    : balance === null ? 'The balance is not known yet'
    : balance < quote.total ? 'Not enough eurobucks' : null

  const buy = async () => {
    if ('problem' in quote || reason !== null) return
    setMessage(null)
    const refusal = await buyArchitecture(campaignId, slug, floors.map(withoutBlankName), quote.total)
    setReads((n) => n + 1)
    if (refusal !== null) { setMessage(refusal); return }
    setDesign([])
    setName('')
    onBought(slug)
  }

  if (!prices) {
    return (
      <CatalogNotice
        availability={catalogAvailability(status, version, [])}
        label="NET Architecture prices"
        detail="NET Architectures cannot be bought until these prices are in the catalog. If the Core Rulebook is already imported, re-extract it."
      />
    )
  }
  // Money also changes elsewhere (the GM pays, a sale): read it again when the player comes back to the shop
  const readBalance = () => setReads((n) => n + 1)
  return (
    <div
      data-testid="shop" className="flex flex-col gap-2" onPointerEnter={readBalance}
      onFocus={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) readBalance() }}
    >
      <p className="text-[11px] text-[#8BBFD4]">
        Sold only at a Night Market with Personal Electronics, run by a Fixer of Rank 4 or higher. Whether one is at hand is the GM's call. Floors cannot be added later.
      </p>
      <input aria-label="Name of the new Architecture" type="text" maxLength={100} value={name} onChange={(e) => { setMessage(null); setName(e.target.value) }} placeholder="e.g. Home_Security" className={`w-full ${FIELD}`} />
      {floors.map((floor, at) => {
        const defense = defenses.find((d) => d.name === floor.defense?.name)
        const weapons = floor.defense?.weapons ?? []
        return (
          <div key={at} data-testid={`shop-floor-${at + 1}`} className="border border-[#152233] rounded-sm p-1.5 flex flex-wrap items-center gap-1">
            <span className="w-5 text-[#4A7A9A]">{at + 1}</span>
            <select aria-label={`Floor ${at + 1} type`} className={FIELD} value={floor.type} onChange={(e) => setFloor(at, blank(e.target.value as ShopFloorType))}>
              {SHOP_FLOOR_TYPES.map((t) => <option key={t} value={t} disabled={(t === 'ice' && ice.length === 0) || (t === 'demon' && demons.length === 0)}>{SHOP_LABELS[t]}</option>)}
            </select>
            {floor.dv !== undefined && (
              <select aria-label={`Floor ${at + 1} DV`} className={FIELD} value={floor.dv} onChange={(e) => setFloor(at, { ...floor, dv: Number(e.target.value) })}>
                {dvs.map((dv) => <option key={dv} value={dv}>DV{dv} ({eb(prices.feature.get(dv)!)})</option>)}
              </select>
            )}
            {(floor.type === 'file' || floor.type === 'control_node') && (
              <input
                aria-label={`Floor ${at + 1} name`} type="text" maxLength={100} value={floor.name ?? ''} placeholder={floor.type === 'file' ? 'what it holds' : 'what else it runs'} className={`flex-1 min-w-24 ${FIELD}`}
                onChange={(e) => { const { name: _old, ...rest } = floor; setFloor(at, e.target.value === '' ? rest : { ...rest, name: e.target.value }) }}
              />
            )}
            {floor.type === 'demon' && (
              <select aria-label={`Floor ${at + 1} Demon`} className={FIELD} value={floor.name} onChange={(e) => setFloor(at, { ...floor, name: e.target.value })}>
                {demons.map((d) => <option key={d.name} value={d.name}>{d.name} ({eb(d.cost)})</option>)}
              </select>
            )}
            {floor.names?.map((n, i) => (
              <select
                key={i} aria-label={`Floor ${at + 1} Black ICE ${i + 1}`} className={FIELD} value={n}
                onChange={(e) => setFloor(at, { ...floor, names: floor.names!.flatMap((o, j) => (j !== i ? [o] : e.target.value === '' ? [] : [e.target.value])) })}
              >
                {floor.names!.length > 1 && <option value="">remove</option>}
                {ice.map((p) => <option key={p.name} value={p.name}>{p.name} ({eb(p.cost)})</option>)}
              </select>
            ))}
            {floor.names && floor.names.length < MAX_SHOP_ICE && (
              <button type="button" className={SMALL_BUTTON} title="Two on a floor cost double each, three cost triple each" onClick={() => setFloor(at, { ...floor, names: [...floor.names!, ice[0].name] })}>+ Black ICE</button>
            )}
            {floor.type === 'control_node' && (
              <select
                aria-label={`Floor ${at + 1} Defense`} className={`max-w-full ${FIELD}`} value={floor.defense?.name ?? ''}
                onChange={(e) => { const { defense: _old, ...rest } = floor; setFloor(at, e.target.value === '' ? rest : { ...rest, defense: { name: e.target.value } }) }}
              >
                <option value="">no Defense</option>
                {defenses.map((d) => <option key={d.name} value={d.name}>{d.name} ({eb(d.cost)})</option>)}
              </select>
            )}
            <button type="button" aria-label={`Remove floor ${at + 1}`} className={`ml-auto ${SMALL_BUTTON}`} disabled={floors.length <= least} onClick={() => change(floors.filter((_, i) => i !== at))}>✕</button>
            {defense && defense.options.length > defense.choose && (
              <div className="w-full pl-6 text-[11px] text-[#8BBFD4]">
                Carries {defense.choose} of these{weapons.length === 0 ? '; picked at random unless you choose' : ''}:
                {defense.options.map((o) => (
                  <label key={o} className="block">
                    <input
                      type="checkbox" className="mr-1" checked={weapons.includes(o)}
                      onChange={() => {
                        const next = weapons.includes(o) ? weapons.filter((w) => w !== o) : [...weapons, o]
                        setFloor(at, { ...floor, defense: { name: defense.name, ...(next.length > 0 ? { weapons: next } : {}) } })
                      }}
                    />
                    {o}
                  </label>
                ))}
              </div>
            )}
          </div>
        )
      })}
      <button type="button" className={SMALL_BUTTON} disabled={floors.length >= most} onClick={() => change([...floors, { type: 'empty' }])}>+ Floor</button>
      {!('problem' in quote) && (
        <div data-testid="shop-quote" className="text-[11px] text-[#8BBFD4]">
          {quote.lines.map((l, i) => <div key={i} className="flex justify-between gap-2"><span className="truncate">{l.label}</span><span className="shrink-0">{eb(l.eb)}</span></div>)}
          <div className="flex justify-between gap-2 border-t border-[#152233] mt-1 pt-1 text-[#D4EEF8]">
            <span>Total ({quote.portable ? 'portable server' : 'not portable'})</span><span>{eb(quote.total)}</span>
          </div>
        </div>
      )}
      <div className="flex justify-between text-[11px] text-[#8BBFD4]"><span>Balance</span><span data-testid="shop-balance">{balance === null ? '—' : eb(balance)}</span></div>
      {(message ?? reason) !== null && <p role={message ? 'alert' : 'note'} className={`text-[11px] ${message ? 'text-[#FF2040]' : 'text-[#FF6B00]'}`}>{message ?? reason}</p>}
      <button
        type="button" onClick={() => void buy()} disabled={loading || reason !== null}
        className="w-full py-1.5 text-xs font-semibold tracking-[0.15em] uppercase rounded-sm font-['Rajdhani',sans-serif] disabled:opacity-30 disabled:cursor-not-allowed"
        style={{ color: '#00BFFF', border: '1px solid #00BFFF' }}
      >
        Buy{'problem' in quote ? '' : ` for ${eb(quote.total)}`}
      </button>
    </div>
  )
}

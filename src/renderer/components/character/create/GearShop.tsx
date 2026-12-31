import { Minus, Plus, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ammoTypeText } from '@shared/data/ammoUnit';
import type { GearItem } from '@shared/types/character';
import { creationQty } from '@shared/data/creationPurchases';
import { CHECKOUT_MAX_QUANTITY } from '@shared/schemas/checkoutLimits';
import { isLuxuryItem, LUXURY_CAUTION } from '@shared/data/priceCategory';
import type { getAffordabilityVariant } from './compliance';
import type { WizardAction } from './wizardState';

type Affordability = ReturnType<typeof getAffordabilityVariant>;

const PRICE_CLASS: Record<Affordability, string> = {
  default: 'text-text-muted', warning: 'text-warning', danger: 'text-danger',
};
const BUTTON_CLASS: Record<Affordability, string> = {
  default: '',
  warning: 'border-warning text-warning hover:border-warning hover:text-warning',
  danger: 'border-danger text-danger hover:border-danger hover:text-danger',
};

interface ShopRowProps {
  item: { name: string; cost: number; availability?: string };
  /** Text after the name (ammunition type, attachment slots). */
  detail?: string;
  description?: string;
  /** Text after the price (ammunition unit). */
  unit?: string;
  affordability: Affordability;
  /** Purchases already listed; every Add buys one more, up to the line cap. */
  quantity: number;
  onAdd: () => void;
}

/** One catalog line of the Gear, Ammo and Attachments tabs. */
export function ShopRow({ item, detail, description, unit, affordability, quantity, onAdd }: ShopRowProps) {
  return (
    <div className="grid grid-cols-[1fr_7rem_auto] gap-2 items-center px-2 py-1.5 bg-background border border-border rounded-none text-xs">
      <div>
        <span className="font-medium">{item.name}</span>
        {detail && <span className="ml-1.5 text-text-muted">{detail}</span>}
        {description && <p className="text-text-muted/70 line-clamp-1 mt-0.5">{description}</p>}
        {isLuxuryItem(item) && <p className="text-warning mt-0.5">{LUXURY_CAUTION}</p>}
      </div>
      <span className={`text-right text-[10px] ${PRICE_CLASS[affordability]}`}>
        {item.cost}eb{unit ? ` ${unit}` : ''}
      </span>
      <Button
        variant="outline"
        size="sm"
        aria-label={`Add ${item.name}`}
        disabled={quantity >= CHECKOUT_MAX_QUANTITY}
        onClick={onAdd}
        className={`h-6 px-2 text-xs ${BUTTON_CLASS[affordability]}`}
      >
        <Plus className="w-3 h-3" />
        {quantity > 0 && <span className="font-mono tabular-nums">{quantity}</span>}
      </Button>
    </div>
  );
}

interface SelectedGearProps {
  gear: ReadonlyArray<string | GearItem>;
  /** Which entries this tab lists. */
  shows: (entry: string | GearItem) => boolean;
  /** Catalog charge of a whole line; null when the catalog does not list it. */
  priceOf: (item: GearItem, quantity: number) => { total: number; unit?: string } | null;
  dispatch: React.Dispatch<WizardAction>;
}

/** The bought lines of one shop tab, each with its count. */
export function SelectedGear({ gear, shows, priceOf, dispatch }: SelectedGearProps) {
  const lines = gear.map((item, index) => ({ item, index })).filter(({ item }) => shows(item));
  if (lines.length === 0) return null;
  return (
    <div className="space-y-1 pt-2 border-t border-border">
      <span className="text-xs font-semibold text-text-muted">Selected ({lines.length})</span>
      {lines.map(({ item, index }) => {
        const remove = (
          <Button
            variant="ghost"
            size="sm"
            aria-label="Remove"
            onClick={() => dispatch({ type: 'REMOVE_GEAR', index })}
            className="h-6 w-6 p-0 text-danger hover:text-danger"
          >
            <X className="w-3 h-3" />
          </Button>
        );
        const rowClass = 'flex items-center justify-between px-3 py-1.5 bg-surface rounded-none text-sm';
        if (typeof item === 'string') return <div key={index} className={rowClass}><span>{item}</span>{remove}</div>;
        const quantity = creationQty(item);
        const price = priceOf(item, quantity);
        const step = (label: string, to: number, disabled: boolean, icon: React.ReactNode) => (
          <Button
            variant="ghost"
            size="sm"
            aria-label={label}
            disabled={disabled}
            onClick={() => dispatch({ type: 'SET_GEAR_QUANTITY', index, quantity: to })}
            className="h-6 w-6 p-0"
          >
            {icon}
          </Button>
        );
        return (
          <div key={index} className={rowClass}>
            <div className="flex items-center gap-2">
              <span>{item.name}</span>
              {item.ammo_type && (
                <span className="text-xs text-text-muted">{ammoTypeText(item.ammo_type)}{price?.unit ? ` · ${price.unit}` : ''}</span>
              )}
              <div className="flex items-center gap-0.5">
                {step('One fewer', quantity - 1, quantity <= 1, <Minus className="w-3 h-3" />)}
                <span className="text-xs font-mono tabular-nums w-5 text-center">{quantity}</span>
                {step('One more', quantity + 1, quantity >= CHECKOUT_MAX_QUANTITY, <Plus className="w-3 h-3" />)}
              </div>
              {price ? (
                <Badge variant="outline" className="text-xs text-neon-green border-neon-green/50">{price.total}eb</Badge>
              ) : (
                <span className="text-xs text-warning">(not in catalog)</span>
              )}
            </div>
            {remove}
          </div>
        );
      })}
    </div>
  );
}

import type { LedgerLine, Worth } from '../InventoryService.js';

/** #621: a sale that brings the listed price, without the Fixer's part in it. */
export const atListPrice = ({ name, price, broken }: Worth): LedgerLine[] => [{ type: 'sell', amount: broken ? 0 : price ?? 0, text: `Sold ${name}` }];

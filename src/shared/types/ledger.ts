/** Kinds of a ledger entry; the CHECK of `character_transactions` (v61) lists the same. `income`: a job or a hustle (#622), `barter`: #122. */
export const TRANSACTION_TYPES = ['purchase', 'sell', 'adjustment', 'seed', 'income', 'barter'] as const;
export type TransactionType = typeof TRANSACTION_TYPES[number];

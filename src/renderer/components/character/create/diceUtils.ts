import { humanityLossAverage } from '@shared/rules/humanity';

/** CSPRNG integer in [0, max). Uses crypto.getRandomValues for uniform distribution. */
export function secureRandomInt(max: number): number {
  const array = new Uint32Array(1);
  crypto.getRandomValues(array);
  return array[0] % max;
}

/** `count` rolls of a d10, each 1-10. */
export function rollD10s(count: number): number[] {
  return Array.from({ length: count }, () => secureRandomInt(10) + 1);
}

export interface DiceResult {
  average: number;
  min: number;
  max: number;
  /** Fixed chargen preset value per Cyberpunk Red rules */
  preset: number;
  display: string;
}

/**
 * Parse a dice expression into statistics.
 * Supports: "2d6", "1d6", "1d6/2", "4d6", plain numbers, "0", and the catalog forms "7 (2d6)", "0 (N/A)",
 * "1d6/2 Round up", "2 (1d6/2 Round up)". The preset (= average, #292) comes from the shared Humanity Loss parser
 * whenever it parses the expression, so the wizard and the server agree.
 * @param expr - Dice expression string
 * @returns Parsed dice result with average, min, max, preset, and display string
 */
export function parseDiceExpression(expr: string): DiceResult {
  const trimmed = expr.trim();
  const sharedPreset = humanityLossAverage(trimmed);

  // Handle empty string or "0"
  if (!trimmed || trimmed === '0') {
    return { average: 0, min: 0, max: 0, preset: 0, display: '0' };
  }

  // Check for divided dice pattern (NdM/K) e.g., "1d6/2"
  const dividedMatch = trimmed.match(/^(\d+)d(\d+)\/(\d+)$/i);
  if (dividedMatch) {
    const numDice = parseInt(dividedMatch[1], 10);
    const numSides = parseInt(dividedMatch[2], 10);
    const divisor = parseInt(dividedMatch[3], 10);

    const min = Math.ceil(numDice / divisor);
    const max = Math.ceil((numDice * numSides) / divisor);
    const average = numDice * (numSides + 1) / 2 / divisor;
    // Chargen preset: round up for divided expressions per CPR rules
    const preset = sharedPreset ?? Math.ceil(average);

    return {
      average,
      min,
      max,
      preset,
      display: `${numDice}d${numSides}/${divisor} (preset ${preset})`,
    };
  }

  // Check for dice pattern (NdM)
  const diceMatch = trimmed.match(/^(\d+)d(\d+)$/i);
  if (diceMatch) {
    const numDice = parseInt(diceMatch[1], 10);
    const numSides = parseInt(diceMatch[2], 10);

    const min = numDice;
    const max = numDice * numSides;
    const average = numDice * (numSides + 1) / 2;
    // Chargen preset: floor for whole-die expressions per CPR rules
    const preset = sharedPreset ?? Math.floor(average);

    return {
      average,
      min,
      max,
      preset,
      display: `${numDice}d${numSides} (preset ${preset})`,
    };
  }

  // Plain number, or a catalog form ("7 (2d6)", "1d6/2 Round up") the shared parser understands
  const plainNumber = sharedPreset ?? parseInt(trimmed, 10);
  if (!isNaN(plainNumber)) {
    return {
      average: plainNumber,
      min: plainNumber,
      max: plainNumber,
      preset: plainNumber,
      display: plainNumber.toString(),
    };
  }

  // Invalid expression - treat as 0
  return { average: 0, min: 0, max: 0, preset: 0, display: '0' };
}

/**
 * Roll dice based on a dice expression.
 * @param expr - Dice expression string (e.g., "2d6", "3", "0")
 * @returns Rolled result as a number
 */
export function rollDice(expr: string): number {
  const trimmed = expr.trim();

  // Handle empty string or "0"
  if (!trimmed || trimmed === '0') {
    return 0;
  }

  // Check for divided dice pattern (NdM/K) e.g., "1d6/2"
  const dividedMatch = trimmed.match(/^(\d+)d(\d+)\/(\d+)$/i);
  if (dividedMatch) {
    const numDice = parseInt(dividedMatch[1], 10);
    const numSides = parseInt(dividedMatch[2], 10);
    const divisor = parseInt(dividedMatch[3], 10);

    let total = 0;
    for (let i = 0; i < numDice; i++) {
      total += secureRandomInt(numSides) + 1;
    }
    return Math.ceil(total / divisor);
  }

  // Check for dice pattern (NdM)
  const diceMatch = trimmed.match(/^(\d+)d(\d+)$/i);
  if (diceMatch) {
    const numDice = parseInt(diceMatch[1], 10);
    const numSides = parseInt(diceMatch[2], 10);

    let total = 0;
    for (let i = 0; i < numDice; i++) {
      total += secureRandomInt(numSides) + 1;
    }
    return total;
  }

  // Plain number
  const plainNumber = parseInt(trimmed, 10);
  if (!isNaN(plainNumber)) {
    return plainNumber;
  }

  // Invalid expression - return 0
  return 0;
}

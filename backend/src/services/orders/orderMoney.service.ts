/**
 * ============================================================================
 * ORDER MONEY SERVICE
 * ============================================================================
 * Deterministic, floating-point-free financial calculations for Oxiro Orders.
 *
 * Convention: ALL amounts stored as INTEGER MINOR UNITS.
 * INR: 1 Rupee = 100 paise → Rs.699.50 = 69950 paise
 * USD: 1 Dollar = 100 cents → $9.99 = 999 cents
 * JPY: 1 Yen = 1 yen (no minor unit)
 *
 * Client-facing APIs receive/return DECIMAL strings or numbers.
 * Internal storage is always INTEGER.
 * ============================================================================
 */

// ISO 4217 minor unit exponents (number of decimal places)
const CURRENCY_EXPONENTS: Record<string, number> = {
  INR: 2, USD: 2, EUR: 2, GBP: 2, AED: 2, SGD: 2, AUD: 2, CAD: 2,
  JPY: 0, KWD: 3, BHD: 3, OMR: 3,
};

/**
 * Returns the minor unit multiplier for a currency (e.g. 100 for INR, 1 for JPY).
 */
export function getMinorUnitMultiplier(currency: string): number {
  const exp = CURRENCY_EXPONENTS[currency.toUpperCase()] ?? 2;
  return Math.pow(10, exp);
}

/**
 * Converts a user-provided decimal amount to minor units (integer).
 * Example: toMinorUnits(699.50, 'INR') => 69950
 *
 * Rounds to nearest integer to handle floating-point representation issues.
 * Input is validated to be finite and non-negative.
 */
export function toMinorUnits(decimalAmount: number, currency: string): number {
  if (!isFinite(decimalAmount) || isNaN(decimalAmount)) {
    throw new Error(`Invalid amount: ${decimalAmount}`);
  }
  if (decimalAmount < 0) {
    throw new Error(`Amount cannot be negative: ${decimalAmount}`);
  }
  const multiplier = getMinorUnitMultiplier(currency);
  return Math.round(decimalAmount * multiplier);
}

/**
 * Converts minor units (integer) back to a decimal string for display.
 * Example: fromMinorUnits(69950, 'INR') => '699.50'
 */
export function fromMinorUnits(minorAmount: number, currency: string): string {
  const exp = CURRENCY_EXPONENTS[currency.toUpperCase()] ?? 2;
  const multiplier = Math.pow(10, exp);
  return (minorAmount / multiplier).toFixed(exp);
}

export interface OrderItemInput {
  productId?: string;
  name: string;
  sku?: string;
  quantity: number;
  unitPrice: number;    // user-facing decimal (e.g. 299.00)
  discount?: number;    // user-facing decimal (e.g. 10.00)
  tax?: number;         // user-facing decimal (e.g. 26.91)
}

export interface ComputedOrderItem {
  productId?: string;
  name: string;
  sku?: string;
  quantity: number;
  unitPrice: number;   // minor units
  discount: number;    // minor units
  tax: number;         // minor units
  lineTotal: number;   // minor units
}

export interface OrderMoneyInput {
  items: OrderItemInput[];
  discount?: number;    // order-level discount, user-facing decimal
  tax?: number;         // order-level tax, user-facing decimal
  shippingFee?: number; // user-facing decimal
  currency: string;
}

export interface ComputedOrderMoney {
  items: ComputedOrderItem[];
  subtotal: number;    // minor units: sum of all item lineTotals
  discount: number;    // minor units: order-level discount
  tax: number;         // minor units: order-level tax
  shippingFee: number; // minor units
  total: number;       // minor units: subtotal - discount + tax + shippingFee
  currency: string;
}

/**
 * Validates and computes all order money fields server-side.
 * Client-provided totals are NEVER trusted — server always recomputes.
 */
export function computeOrderMoney(input: OrderMoneyInput): ComputedOrderMoney {
  const { currency } = input;

  if (!currency || currency.length !== 3) {
    throw new Error('Currency must be a valid 3-letter ISO 4217 code');
  }

  if (!input.items || input.items.length === 0) {
    throw new Error('At least one item is required');
  }

  const items: ComputedOrderItem[] = input.items.map((item, idx) => {
    if (!item.name || item.name.trim() === '') {
      throw new Error(`Item ${idx + 1}: name is required`);
    }
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      throw new Error(`Item ${idx + 1}: quantity must be a positive integer`);
    }
    if (!isFinite(item.unitPrice) || item.unitPrice < 0) {
      throw new Error(`Item ${idx + 1}: unitPrice must be a non-negative number`);
    }

    const unitPriceMinor = toMinorUnits(item.unitPrice, currency);
    const discountMinor  = toMinorUnits(item.discount ?? 0, currency);
    const taxMinor       = toMinorUnits(item.tax ?? 0, currency);

    // lineTotal = (unitPrice × quantity) - itemDiscount + itemTax
    const gross     = unitPriceMinor * item.quantity;
    const lineTotal = Math.max(0, gross - discountMinor + taxMinor);

    return {
      productId: item.productId,
      name: item.name.trim(),
      sku: item.sku,
      quantity: item.quantity,
      unitPrice: unitPriceMinor,
      discount: discountMinor,
      tax: taxMinor,
      lineTotal,
    };
  });

  // Subtotal = sum of item lineTotals (already includes item-level tax/discount)
  const subtotal    = items.reduce((sum, i) => sum + i.lineTotal, 0);
  const discount    = toMinorUnits(input.discount ?? 0, currency);
  const tax         = toMinorUnits(input.tax ?? 0, currency);
  const shippingFee = toMinorUnits(input.shippingFee ?? 0, currency);

  // Server-computed total: subtotal - orderDiscount + orderTax + shippingFee
  const total = Math.max(0, subtotal - discount + tax + shippingFee);

  return { items, subtotal, discount, tax, shippingFee, total, currency: currency.toUpperCase() };
}

/**
 * Validates that a stored minor-unit amount is a safe integer.
 */
export function assertValidMinorUnit(value: number, fieldName: string): void {
  if (!Number.isInteger(value) || !isFinite(value) || value < 0) {
    throw new Error(`${fieldName} must be a non-negative integer (minor units)`);
  }
}

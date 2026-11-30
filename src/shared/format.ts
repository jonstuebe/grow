import type { Cents } from './money'

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  trailingZeroDisplay: 'stripIfInteger',
} as Intl.NumberFormatOptions)

/**
 * Formats integer cents as USD, dropping `.00` for whole dollars:
 * `123456` → `"$1,234.56"`, `5000` → `"$50"`, `-250` → `"-$2.50"`.
 * Ported from the RN app's `utils/format.ts`, but takes cents.
 */
export const formatCurrency = (cents: Cents): string =>
  currencyFormatter.format(cents / 100)

/**
 * Progress toward a goal as a percentage (0 → ∞, not capped at 100). Returns 0
 * when there is no positive target. Clamp with `Math.min(progress, 100)` for
 * fill widths.
 */
export const getProgress = (currentCents: Cents, targetCents: Cents): number =>
  targetCents <= 0 ? 0 : Math.max((currentCents / targetCents) * 100, 0)

/** `"42%"`, rounded, for the trailing label on account rows. */
export const formatProgress = (currentCents: Cents, targetCents: Cents): string =>
  `${Math.round(getProgress(currentCents, targetCents))}%`

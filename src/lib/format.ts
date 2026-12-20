/** An upload limit in whole megabytes, e.g. „25 MB“. */
export function formatBytes(bytes: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: "megabyte",
    maximumFractionDigits: 0,
  }).format(bytes / (1024 * 1024));
}

/**
 * A credit amount (the contract's `Decimal`, a string such as `"120.00"`) in
 * the person's locale and without needless decimals: „120“, „1,50“. A value
 * that is not a number is shown as sent.
 */
export function formatCredits(amount: string, locale: string): string {
  const value = Number(amount);
  if (amount.trim() === "" || !Number.isFinite(value)) return amount;
  const whole = Number.isInteger(value);
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/**
 * What picks the plural form of a credit amount („1 Credit“, „2 Credits“):
 * the amount as a number, `NaN` (the „other“ form) when it is none.
 */
export function creditCount(amount: string): number {
  return amount.trim() === "" ? Number.NaN : Number(amount);
}

/** An upload limit in whole megabytes, e.g. „25 MB“. */
export function formatBytes(bytes: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: "megabyte",
    maximumFractionDigits: 0,
  }).format(bytes / (1024 * 1024));
}

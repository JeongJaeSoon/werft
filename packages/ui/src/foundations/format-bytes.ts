const UNITS = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;

export function formatBytes(bytes: number, locale: string): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const said = new Intl.NumberFormat(locale, {
    style: "unit",
    // "byte" is written out where the others are letters: "100byte", "1.5kB".
    unit: UNITS[Math.max(unit, 1)],
    unitDisplay: "short",
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(value);
  return unit === 0 ? said.replace(/kB$/i, "B") : said;
}

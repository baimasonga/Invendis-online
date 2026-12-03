/** Never turn absent, invalid, or future tracker time into a fresh server fix. */
export function parseHardwareTimestamp(value: unknown, now = Date.now()): string | null {
  if (value == null || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  const ms = Number.isFinite(number) && number > 0
    ? (number > 1e12 ? number : number * 1000)
    : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && ms > 0 && ms <= now ? new Date(ms).toISOString() : null;
}

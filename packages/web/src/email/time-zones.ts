export const DEFAULT_TIME_ZONE = 'America/Los_Angeles';

const COMMON = [DEFAULT_TIME_ZONE, 'America/Denver', 'America/Phoenix', 'America/Chicago', 'America/New_York', 'America/Anchorage', 'Pacific/Honolulu'];

/** The time zone this phone or computer is set to. */
export const deviceTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TIME_ZONE;

/** "Los Angeles (Pacific Time)". */
export function zoneName(id: string): string {
  const city = (id.split('/').pop() ?? id).replace(/_/g, ' ');
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: id, timeZoneName: 'longGeneric' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value;
    return name ? `${city} (${name})` : city;
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    return city; // a zone this browser doesn't know
  }
}

/** US zones first, then every other one; `include` are always offered (the saved zone, the device's). */
export function zoneChoices(include: string[]): { common: string[]; others: string[] } {
  const common = [...new Set([...COMMON, ...include])];
  return { common, others: Intl.supportedValuesOf('timeZone').filter((z) => !common.includes(z)) };
}

/** "6:00 AM" */
export const hourName = (hour: number): string => `${hour % 12 || 12}:00 ${hour < 12 ? 'AM' : 'PM'}`;

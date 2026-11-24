// Military time formatting: local (EET, UTC+2 in winter), Zulu, and DTG.
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const pad = (n: number) => String(n).padStart(2, "0");

export function simDate(startIso: string, t: number): Date {
  return new Date(Date.parse(startIso) + t * 1000);
}

export function localHms(d: Date, offsetH = 2): string {
  const l = new Date(d.getTime() + offsetH * 3600_000);
  return `${pad(l.getUTCHours())}:${pad(l.getUTCMinutes())}:${pad(l.getUTCSeconds())}`;
}

export function zuluHms(d: Date): string {
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}Z`;
}

/** Date-time group, e.g. 240110ZNOV26 */
export function dtg(d: Date): string {
  return `${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}Z${MONTHS[d.getUTCMonth()]}${String(d.getUTCFullYear()).slice(2)}`;
}

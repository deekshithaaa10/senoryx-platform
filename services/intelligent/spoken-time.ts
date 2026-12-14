// Turns "Tuesday at 3pm" into a real date and time. A model only copies the words: working out dates is done
// here, by fixed rules, so it cannot be a guess. Everything is India time.
const DAY_MS = 86_400_000, IST = 330 * 60_000;
export const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export const istDate = (d: Date | number | string) => new Date(new Date(d).getTime() + IST).toISOString().slice(0, 10);
export const istTime = (d: Date | number | string) => new Date(new Date(d).getTime() + IST).toISOString().slice(11, 16);
export const toInstant = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`);

/** A calendar date as YYYY-MM-DD, or null. A weekday means the next one that is not today. */
export function readDay(text: string | undefined, now = new Date()): string | null {
  const s = (text ?? '').toLowerCase().trim(), plus = (n: number) => istDate(now.getTime() + n * DAY_MS);
  if (!s) return null;
  if (s === 'today') return plus(0);
  if (s === 'tomorrow') return plus(1);
  if (s === 'day after tomorrow') return plus(2);
  const iso = s.match(/\d{4}-\d{2}-\d{2}/)?.[0];
  if (iso) return valid(iso);
  const wanted = DAYS.findIndex((d) => s.includes(d));
  if (wanted >= 0) return plus(((wanted - new Date(`${plus(0)}T00:00:00Z`).getUTCDay() + 6) % 7) + 1);
  const month = MONTHS.findIndex((m) => new RegExp(`\\b${m}`).test(s)), day = Number(s.match(/\d{1,2}/)?.[0]);
  if (month < 0 || !day) return null;
  const on = (year: number) => valid(`${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  const year = Number(plus(0).slice(0, 4)), date = on(year);
  return date && date < plus(0) ? on(year + 1) : date;
}
const valid = (iso: string) => { const d = new Date(`${iso}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(iso) ? iso : null; };

/** A time as HH:MM, or null. "at 3" means the afternoon: nobody books an interview at three in the morning. */
export function readTime(text: string | undefined): string | null {
  const s = (text ?? '').toLowerCase().trim();
  if (s === 'noon') return '12:00';
  const m = s.match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (m[3]) { if (h < 1 || h > 12) return null; h = (h % 12) + (m[3] === 'pm' ? 12 : 0); } else if (!m[2] && h >= 1 && h <= 7) h += 12;
  return h < 24 && min < 60 ? `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}` : null;
}

/** "last 2 weeks" as a number of days, or null. Reports count back from today, so "last month" is the last 30 days. */
export function readPeriod(text: string | undefined): number | null {
  const s = (text ?? '').toLowerCase(), m = s.match(/(\d+|\ba|\bone|\btwo|\bthree|\bsix)?\s*\b(today|day|week|fortnight|month|quarter|year)s?\b/);
  if (!m) return null;
  const n = { a: 1, one: 1, two: 2, three: 3, six: 6 }[m[1]] ?? Number(m[1] ?? 1);
  const days = n * { today: 1, day: 1, week: 7, fortnight: 14, month: 30, quarter: 90, year: 365 }[m[2]]!;
  return days >= 1 ? Math.min(days, 365) : null;
}

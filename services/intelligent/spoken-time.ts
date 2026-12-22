// Turns "Tuesday at 3pm" into a real date and time. A model only copies the words: working out dates is done
// here, by fixed rules, so it cannot be a guess. Everything is India time. Each reader knows a closed list of words and
// returns null for anything else, and then Copilot asks (S6 BR-15).
const DAY_MS = 86_400_000, IST = 330 * 60_000;
export const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

export const istDate = (d: Date | number | string) => new Date(new Date(d).getTime() + IST).toISOString().slice(0, 10);
export const istTime = (d: Date | number | string) => new Date(new Date(d).getTime() + IST).toISOString().slice(11, 16);
export const toInstant = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`);

const wordsOf = (text: string | undefined, gaps: RegExp) => (text ?? '').toLowerCase().split(gaps).filter(Boolean);
/** Where a name, or its first three letters or more, is in a list. -1 when it is not there. */
const placeIn = (list: string[], word: string | undefined) => (word && word.length >= 3 ? list.findIndex((x) => x.startsWith(word)) : -1);
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const valid = (iso: string) => { const d = new Date(`${iso}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(iso) ? iso : null; };

const NEAR = new Map([['today', 0], ['tomorrow', 1], ['day after tomorrow', 2], ['yesterday', -1], ['day before yesterday', -2]]);
/**
 * A calendar date as YYYY-MM-DD, or null. A weekday means the next one that is not today, and a date without a year the
 * next one to come. With `back`, for things that are over, both mean the last one instead.
 */
export function readDay(text: string | undefined, now = new Date(), back = false): string | null {
  const plus = (n: number) => istDate(now.getTime() + n * DAY_MS), today = plus(0);
  const said = wordsOf(text, /[\s,]+/).filter((w) => w !== 'on' && w !== 'the');
  const near = NEAR.get(said.join(' '));
  if (near !== undefined) return (back ? near > 0 : near < 0) ? null : plus(near);

  let weekday = -1, month = -1, day = 0, year = 0, nextWeek = false, exact: string | undefined;
  for (let i = 0; i < said.length; i++) {
    const w = said[i], after = said[i + 1];
    if (w === 'next' && after === 'week' && !back && !nextWeek) { nextWeek = true; i++; }
    else if ((back ? ['last'] : ['this', 'coming', 'next']).includes(w) && (placeIn(DAYS, after) >= 0 || (w === 'this' && after === 'coming'))) continue;
    else if (placeIn(DAYS, w) >= 0 && weekday < 0) weekday = placeIn(DAYS, w);
    else if (placeIn(MONTHS, w) >= 0 && month < 0) month = placeIn(MONTHS, w);
    else if (/^\d{1,2}(?:st|nd|rd|th)?$/.test(w) && !day) day = parseInt(w, 10);
    else if (/^\d{4}$/.test(w) && !year) year = Number(w);
    else if (/^\d{4}-\d{2}-\d{2}$/.test(w) && !exact) exact = w;
    else if (w !== 'of' || !day || placeIn(MONTHS, after) < 0) return null;
  }

  if (exact || day || month >= 0 || year) {
    if (nextWeek || (exact ? day || month >= 0 || year : !day || month < 0)) return null;
    const on = (y: number) => valid(`${y}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`), first = Number(today.slice(0, 4));
    // Five years cover 29 February.
    const date = exact ? valid(exact) : year ? on(year) : Array.from({ length: 5 }, (_, i) => on(back ? first - i : first + i)).find((d) => d && (back ? d <= today : d >= today)) ?? null;
    // "Friday 9 January" is one of two days when 9 January is a Saturday.
    return date && (weekday < 0 || weekdayOf(date) === weekday) ? date : null;
  }
  if (weekday < 0) return null;
  const from = weekdayOf(today);
  if (nextWeek) return plus(7 - ((from + 6) % 7) + ((weekday + 6) % 7));
  return back ? plus(-(((from - weekday + 6) % 7) + 1)) : plus(((weekday - from + 6) % 7) + 1);
}

/** A time as HH:MM, or null. "at 3" and "3:30" mean the afternoon: nobody books an interview at three in the morning. "03:30" is read as it stands. */
export function readTime(text: string | undefined): string | null {
  const s = (text ?? '').toLowerCase().trim();
  if (s === 'noon') return '12:00';
  const m = s.match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (m[3]) { if (h < 1 || h > 12) return null; h = (h % 12) + (m[3] === 'pm' ? 12 : 0); } else if (!m[1].startsWith('0') && h >= 1 && h <= 7) h += 12;
  return h < 24 && min < 60 ? `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}` : null;
}
/** Both ends of "8 to 10 pm". The start takes the "pm" of the end when it is then still before it, so "10 to 1 pm" starts in the morning. */
export function readRange(start: string | undefined, end: string | undefined): [string | null, string | null] {
  const to = readTime(end), half = end?.match(/(?:am|pm)\s*$/i)?.[0];
  const same = half && /^\s*[1-9]\d?(?:[:.]\d{2})?\s*$/.test(start ?? '') ? readTime(`${start!.trim()} ${half}`) : null;
  return [same && to && same < to ? same : readTime(start), to];
}

const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const UNITS = new Map([['day', 1], ['week', 7], ['fortnight', 14], ['month', 30], ['quarter', 90], ['year', 365]]);
const BEFORE_A_UNIT = new Set(['last', 'past', 'previous', 'this', 'the', 'a', 'for', 'in', 'over', 'during', 'of']);
/** "last 2 weeks" as a number of days, or null. Reports count back from today, so "last month" is the last 30 days, and they go back one year. */
export function readPeriod(text: string | undefined): number | null {
  const said = wordsOf(text, /[\s-]+/), unit = said.pop();
  if (unit === 'today') return said.every((w) => BEFORE_A_UNIT.has(w)) ? 1 : null;
  const size = unit && UNITS.get(unit.replace(/s$/, '')), count = said.at(-1) ?? '';
  if (!size) return null;
  const n = /^\d+$/.test(count) ? Number(count) : NUMBERS.indexOf(count) + 1 || undefined;
  if (n !== undefined) said.pop();
  const days = (n ?? 1) * size;
  return said.every((w) => BEFORE_A_UNIT.has(w)) && days >= 1 && days <= 365 ? days : null;
}

/** "Monday to Friday" or "every day except Sunday" as weekday numbers, Sunday being 0, or null. */
export function readWeekdays(text: string | undefined): number[] | null {
  const [yes, no, ...more] = (text ?? '').toLowerCase().replace(/\bevery day\b|\bdaily\b/g, 'everyday').replace(/[-–—]/g, ' to ').split(/\bexcept\b/);
  const days = listed(yes), not = no === undefined ? new Set<number>() : listed(no);
  const left = days && not && !more.length ? [...days].filter((d) => !not.has(d)).sort() : [];
  return left.length ? left : null;
}
const GROUPS = new Map([['weekday', [1, 2, 3, 4, 5]], ['weekend', [0, 6]], ['everyday', [0, 1, 2, 3, 4, 5, 6]]]);
function listed(text: string): Set<number> | null {
  const said = wordsOf(text, /[\s,&/]+/).filter((w) => !['and', 'on', 'from', 'every', 'all', 'the'].includes(w)), out = new Set<number>();
  const dayAt = (i: number) => { const w = said[i], plural = DAYS.findIndex((d) => `${d}s` === w); return plural >= 0 ? plural : placeIn(DAYS, w); };
  for (let i = 0; i < said.length; i++) {
    const group = GROUPS.get(said[i].replace(/s$/, '')), first = dayAt(i);
    if (group) group.forEach((d) => out.add(d));
    else if (first < 0) return null;
    else if (/^(?:to|till|until|through)$/.test(said[i + 1] ?? '')) {
      const last = dayAt(i + 2);
      if (last < 0) return null;
      for (let d = first; ; d = (d + 1) % 7) { out.add(d); if (d === last) break; }
      i += 2;
    } else out.add(first);
  }
  return out.size ? out : null;
}

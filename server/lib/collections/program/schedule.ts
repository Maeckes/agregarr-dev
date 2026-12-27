/**
 * Program schedule for random collections: which theme is on today.
 *
 * Priority: an event that covers today > the theme rotation > the
 * collection's own theme > none (plain random pool).
 *
 * Day specs (case-insensitive), each with an optional +N / -N day offset:
 *   "24-12"          day-month, every year
 *   "easter"         Easter Sunday (western)
 *   "good-friday", "ascension", "pentecost"   derived from Easter
 *   "advent1"        first Sunday of Advent
 *   "thanksgiving"   US Thanksgiving (4th Thursday of November)
 * Examples: "easter-2", "24-12-3", "advent1+7"
 */

export interface ProgramEvent {
  name: string;
  start: string;
  end: string;
  theme: string;
}

export interface ProgramRotation {
  themes: string[];
  everyDays: number;
  /** ISO date the rotation counts from (defaults to 2026-01-05, a Monday) */
  anchor?: string;
  /** Pick a random theme each period instead of going in order */
  shuffle?: boolean;
  /** A theme picked by hand (or kept on edit) for one period */
  current?: { theme: string; period: number };
}

export interface CollectionProgram {
  rotation?: ProgramRotation;
  events?: ProgramEvent[];
}

export interface ActiveTheme {
  theme: string;
  source: 'event' | 'rotation' | 'default';
  eventName?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_ANCHOR = '2026-01-05';

/** Dates are handled as UTC midnights of the local calendar day */
function utcDay(y: number, m: number, d: number): number {
  return Date.UTC(y, m - 1, d);
}

export function localDay(date: Date): number {
  return utcDay(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

/** Western Easter Sunday (anonymous Gregorian algorithm) */
export function easterSunday(year: number): number {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return utcDay(year, month, day);
}

function nthWeekday(year: number, month: number, weekday: number, n: number) {
  const first = new Date(utcDay(year, month, 1)).getUTCDay();
  const day = 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
  return utcDay(year, month, day);
}

const NAMED: Record<string, (year: number) => number> = {
  easter: easterSunday,
  'good-friday': (y) => easterSunday(y) - 2 * DAY_MS,
  ascension: (y) => easterSunday(y) + 39 * DAY_MS,
  pentecost: (y) => easterSunday(y) + 49 * DAY_MS,
  advent1: (y) => {
    // Sunday between 27 Nov and 3 Dec
    const christmas = new Date(utcDay(y, 12, 25)).getUTCDay();
    return (
      utcDay(y, 12, 25) - ((christmas === 0 ? 7 : christmas) + 21) * DAY_MS
    );
  },
  thanksgiving: (y) => nthWeekday(y, 11, 4, 4),
};

/** Resolve a day spec for a year; null if the spec is invalid */
export function resolveDaySpec(spec: string, year: number): number | null {
  const s = spec.trim().toLowerCase().replace(/\s+/g, '');
  const dm = s.match(/^(\d{1,2})[-.](\d{1,2})([+-]\d+)?$/);
  if (dm) {
    const d = Number(dm[1]);
    const m = Number(dm[2]);
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    // 29-02 in a year without it (or 31-04) means the month's last day
    const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
    return utcDay(year, m, Math.min(d, last)) + Number(dm[3] ?? 0) * DAY_MS;
  }
  const named = s.match(/^([a-z]+(?:-[a-z]+)*[0-9]?)([+-]\d+)?$/);
  if (named && NAMED[named[1]]) {
    return NAMED[named[1]](year) + Number(named[2] ?? 0) * DAY_MS;
  }
  return null;
}

export function isValidDaySpec(spec: string): boolean {
  return resolveDaySpec(spec, 2026) !== null;
}

/** Does the event cover the given day? Handles ranges across New Year. */
export function eventCovers(event: ProgramEvent, day: number): boolean {
  const year = new Date(day).getUTCFullYear();
  for (const y of [year - 1, year]) {
    const start = resolveDaySpec(event.start, y);
    let end = resolveDaySpec(event.end || event.start, y);
    if (start === null || end === null) return false;
    if (end < start) {
      end = resolveDaySpec(event.end || event.start, y + 1);
      if (end === null) return false;
    }
    if (day >= start && day <= end) return true;
  }
  return false;
}

/** Stable pseudo-random number for a rotation period (same all period long) */
function periodHash(period: number): number {
  let h = (period | 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Number of the rotation period a day falls in */
export function rotationPeriod(
  rotation: Pick<ProgramRotation, 'anchor' | 'everyDays'>,
  day: number
): number {
  const anchor = Date.parse(rotation.anchor || DEFAULT_ANCHOR);
  const anchorDay = isNaN(anchor) ? Date.parse(DEFAULT_ANCHOR) : anchor;
  const every = Math.max(1, Math.floor(rotation.everyDays || 7));
  return Math.floor((day - anchorDay) / (every * DAY_MS));
}

export function rotationThemeIndex(
  rotation: ProgramRotation,
  day: number
): number {
  const period = rotationPeriod(rotation, day);
  const n = rotation.themes.length;
  const current = rotation.current;
  if (current && current.period === period) {
    const i = rotation.themes.findIndex(
      (t) => t.trim() === current.theme.trim()
    );
    if (i >= 0) return i;
  }
  if (rotation.shuffle) return periodHash(period) % n;
  return ((period % n) + n) % n;
}

export function resolveActiveTheme(
  program: CollectionProgram | undefined,
  defaultTheme: string | undefined,
  now: Date = new Date()
): ActiveTheme | null {
  const day = localDay(now);
  for (const event of program?.events ?? []) {
    if (event.theme?.trim() && eventCovers(event, day)) {
      return {
        theme: event.theme.trim(),
        source: 'event',
        eventName: event.name,
      };
    }
  }
  const themes = (program?.rotation?.themes ?? []).filter((t) => t?.trim());
  if (program?.rotation && themes.length > 0) {
    const i = rotationThemeIndex({ ...program.rotation, themes }, day);
    return { theme: themes[i].trim(), source: 'rotation' };
  }
  if (defaultTheme?.trim()) {
    return { theme: defaultTheme.trim(), source: 'default' };
  }
  return null;
}

const tagSlug = (t: string) =>
  t
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/**
 * "Cozy, christmas movies, comedy + crime" ->
 * ["cozy", "christmas-movies", "comedy+crime"] (Letterboxd tag slugs).
 * A comma joins pools (or), a plus asks for lists in all of them (and).
 */
export function themeTags(theme: string): string[] {
  return Array.from(
    new Set(
      theme
        .split(/[,;|]/)
        .map((t) =>
          Array.from(new Set(t.split('+').map(tagSlug).filter(Boolean)))
            .sort()
            .join('+')
        )
        .filter(Boolean)
    )
  );
}

/** The single tags of a tag list, "comedy+crime" counting as both */
export function flatTags(tags: string[]): Set<string> {
  return new Set(themeTags(tags.join(',')).flatMap((t) => t.split('+')));
}

/** Whether a list with these tags belongs to a theme tag ("a+b": both) */
export function tagMatches(tag: string, listTags: Set<string>): boolean {
  return tag.split('+').every((part) => listTags.has(part));
}

/** Program with events but no rotation or default theme: an event-only row */
export function isEventOnlyProgram(
  program: CollectionProgram | undefined,
  defaultTheme: string | undefined
): boolean {
  const hasEvents = (program?.events ?? []).some((e) => e.theme?.trim());
  const hasRotation = (program?.rotation?.themes ?? []).some((t) => t?.trim());
  return hasEvents && !hasRotation && !defaultTheme?.trim();
}

/** Event-only random collection with no event running today */
export function isProgramOffAir(
  config: {
    subtype?: string;
    randomTheme?: string;
    program?: CollectionProgram;
  },
  now: Date = new Date()
): boolean {
  return (
    config.subtype === 'random' &&
    isEventOnlyProgram(config.program, config.randomTheme) &&
    resolveActiveTheme(config.program, undefined, now) === null
  );
}

/**
 * Whether a collection is deleted from Plex while inactive: the time
 * restriction says so, or it is an event-only program row between events.
 * Such collections must not be promoted or reported missing while off air.
 */
export function removedFromPlexWhenInactive(
  config: {
    subtype?: string;
    randomTheme?: string;
    program?: CollectionProgram;
    timeRestriction?: { removeFromPlexWhenInactive?: boolean };
  },
  now: Date = new Date()
): boolean {
  return (
    !!config.timeRestriction?.removeFromPlexWhenInactive ||
    isProgramOffAir(config, now)
  );
}

/**
 * Display label of the active theme for "{theme}" in collection titles:
 * the event name during an event, otherwise the first tag in title case
 * ("sci-fi" -> "Sci-Fi", "rom com" -> "Rom Com").
 */
export function activeThemeLabel(
  program: CollectionProgram | undefined,
  defaultTheme: string | undefined,
  now: Date = new Date()
): string {
  const active = resolveActiveTheme(program, defaultTheme, now);
  if (!active) return '';
  if (active.source === 'event' && active.eventName?.trim()) {
    return active.eventName.trim();
  }
  const first = active.theme.split(/[,;|]/)[0]?.trim() ?? '';
  return first.replace(
    /(^|[\s\-/])([a-z])/g,
    (_m, sep: string, c: string) => sep + c.toUpperCase()
  );
}

/** Replace "{theme}" in a collection title with the active theme label */
export function applyThemeToTitle(
  title: string,
  program: CollectionProgram | undefined,
  defaultTheme: string | undefined,
  now: Date = new Date()
): string {
  if (!title.includes('{theme}')) return title;
  return title
    .replace(/\{theme\}/g, activeThemeLabel(program, defaultTheme, now))
    .replace(/\s{2,}/g, ' ')
    .replace(/[\s:–-]+$/, '')
    .trim();
}

export type SeasonMode = 'meteorological' | 'astronomical';

/** Spring to winter by whole months, or from equinox/solstice (Germany) */
const FOUR_SEASONS: Record<
  SeasonMode,
  Record<string, { start: string; end: string }>
> = {
  meteorological: {
    spring: { start: '01-03', end: '31-05' },
    summer: { start: '01-06', end: '31-08' },
    autumn: { start: '01-09', end: '30-11' },
    winter: { start: '01-12', end: '29-02' },
  },
  astronomical: {
    spring: { start: '20-03', end: '20-06' },
    summer: { start: '21-06', end: '22-09' },
    autumn: { start: '23-09', end: '20-12' },
    winter: { start: '21-12', end: '19-03' },
  },
};

let seasonMode: SeasonMode = 'meteorological';

export function setSeasonMode(mode?: string | null): void {
  seasonMode = mode === 'astronomical' ? 'astronomical' : 'meteorological';
}

export function getSeasonMode(): SeasonMode {
  return seasonMode;
}

/** Seasons a list can be limited to; "any" switches the title guess off */
export function listSeasons(): Record<string, { start: string; end: string }> {
  const four = FOUR_SEASONS[seasonMode];
  return {
    spring: four.spring,
    summer: four.summer,
    autumn: four.autumn,
    halloween: { start: '01-10', end: '31-10' },
    winter: four.winter,
    christmas: { start: '01-12', end: '26-12' },
  };
}

const SEASON_WORDS: [RegExp, string][] = [
  [/\b(christmas|xmas|holiday season|weihnacht\w*|advent)\b/i, 'christmas'],
  [/\b(halloween|spooky season|spooktober)\b/i, 'halloween'],
  [/\b(fall|autumn\w*|herbst\w*|october|november)\b/i, 'autumn'],
  [/\b(winter\w*|snow\w*)\b/i, 'winter'],
  [/\b(summer\w*|sommer\w*)\b/i, 'summer'],
  [/\b(spring\w*|frühling\w*)\b/i, 'spring'],
];

/** The season a list title suggests (e.g. "cozy fall movies" -> autumn) */
export function seasonFromTitle(title?: string | null): string | undefined {
  if (!title) return undefined;
  return SEASON_WORDS.find(([re]) => re.test(title))?.[1];
}

/** "autumn", "any" or a range "01-09..30-11" (day specs as in events) */
export function parseListWhen(
  when?: string | null
): { start: string; end: string } | 'any' | null {
  const w = (when ?? '').trim().toLowerCase();
  if (!w) return null;
  if (w === 'any') return 'any';
  const seasons = listSeasons();
  if (seasons[w]) return seasons[w];
  const [start, end] = w.split('..').map((s) => s.trim());
  if (start && isValidDaySpec(start) && (!end || isValidDaySpec(end))) {
    return { start, end: end || start };
  }
  return null;
}

/**
 * May a list be drawn on this day? Its own "when" wins; without one the
 * title's season applies; lists with neither are always fine.
 */
export function listInSeason(
  when: string | undefined,
  title: string | undefined | null,
  now: Date = new Date()
): boolean {
  const parsed = parseListWhen(when) ?? parseListWhen(seasonFromTitle(title));
  if (!parsed || parsed === 'any') return true;
  return eventCovers({ name: '', theme: '', ...parsed }, localDay(now));
}

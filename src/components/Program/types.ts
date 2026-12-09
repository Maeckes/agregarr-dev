import type { CollectionProgramConfig } from '@app/types/collections';

export interface Segment {
  from: string;
  to: string;
  theme: string | null;
  source: 'event' | 'rotation' | 'default' | null;
  eventName?: string;
}

export interface ProgramCollection {
  id: string;
  name: string;
  displayName?: string;
  /** '' = named after the list it shows */
  title?: string;
  type: string;
  libraryName?: string;
  randomTheme: string;
  program: CollectionProgramConfig;
  eventOnly: boolean;
  current?: { url: string; title: string } | null;
  ownLists?: OwnList[];
  ownListsOnly?: boolean;
  blockedLists?: string[];
  /** index = Date.getDay(); null = every day */
  weekdays?: boolean[] | null;
  timeline: Segment[];
}

export interface OwnList {
  url: string;
  title?: string;
  tags?: string[];
}

export interface FoundList {
  url: string;
  title: string;
  tag: string;
  /** All tags, when the list was re-tagged */
  tags?: string[];
}

/** Readable name from a list URL: .../list/good-films-90-minutes/ */
export const listNameFromUrl = (url: string) => {
  const slug = url.replace(/\/+$/, '').split('/').pop() ?? url;
  const words = slug.replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const DAY_SHORT = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

/** "Every day", "Fr–Su", "Mo, We" */
export const daysLabel = (weekdays?: boolean[] | null) => {
  if (!weekdays) return 'Every day';
  const on = [1, 2, 3, 4, 5, 6, 0].filter((d) => weekdays[d]);
  if (on.length === 0) return 'Off';
  if (on.length === 7) return 'Every day';
  const order = [1, 2, 3, 4, 5, 6, 0];
  const idx = on.map((d) => order.indexOf(d));
  const consecutive = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
  return consecutive && on.length > 2
    ? `${DAY_SHORT[on[0]]}–${DAY_SHORT[on[on.length - 1]]}`
    : on.map((d) => DAY_SHORT[d]).join(', ');
};

export interface ProgramResponse {
  from: string;
  days: number;
  collections: ProgramCollection[];
}

export const DAY_MS = 24 * 60 * 60 * 1000;

export const rowColor = (index: number) =>
  `hsl(${(index * 137) % 360} 60% 55%)`;

/** "sci-fi, space" -> "Sci-Fi" */
export const themeLabel = (theme: string) => {
  const tags = theme
    .split(/[,;|]/)
    .map((t) => t.trim())
    .filter(Boolean);
  const first = (tags[0] ?? '').replace(
    /(^|[\s\-/])([a-z])/g,
    (_m, sep: string, c: string) => sep + c.toUpperCase()
  );
  return tags.length > 1 ? `${first} +${tags.length - 1}` : first;
};

export const isOff = (c: ProgramCollection) =>
  !!c.weekdays && c.weekdays.every((d) => !d);

/** What a row shows on a given day (ISO date), or null */
export const segmentOn = (c: ProgramCollection, iso: string) => {
  const weekday = new Date(`${iso}T12:00:00`).getDay();
  if (c.weekdays && !c.weekdays[weekday]) return null;
  return c.timeline.find((s) => s.from <= iso && iso <= s.to) ?? null;
};

/** Name as Plex shows it: the fixed title, or the list drawn now */
export const rowName = (c: ProgramCollection) =>
  c.title
    ? c.displayName ?? c.name
    : c.current?.title || c.displayName || c.name;

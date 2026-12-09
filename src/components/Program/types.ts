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
  /** index = Date.getDay(); null = every day */
  weekdays?: boolean[] | null;
  timeline: Segment[];
}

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

import type {
  CollectionProgram,
  ProgramEvent,
} from '@server/lib/collections/program/schedule';
import {
  applyThemeToTitle,
  getSeasonMode,
  isEventOnlyProgram,
  isValidDaySpec,
  localDay,
  parseListWhen,
  resolveActiveTheme,
  rotationPeriod,
  setSeasonMode,
  themeTags,
} from '@server/lib/collections/program/schedule';
import { programThemeKey } from '@server/lib/collections/program/themeWatcher';
import { IndividualCollectionScheduler } from '@server/lib/collections/services/IndividualCollectionScheduler';
import { TimeRestrictionUtils } from '@server/lib/collections/utils/TimeRestrictionUtils';
import { getSettings } from '@server/lib/settings';
import { Router } from 'express';

/**
 * Program API: themes and schedules of random Letterboxd/MDBList collections.
 *
 *   GET  /program?days=365   all programmable collections + resolved timeline
 *   PUT  /program            { collections: [{ id, randomTheme?, program? }] }
 *   GET  /program/:id        one collection's theme and program
 *   PUT  /program/:id        { randomTheme?, program? }
 *   GET  /program/lists      lists re-tagged or blocked for every row
 *   PUT  /program/lists      { url, tags?, blocked?, title? }
 *   GET  /program/:id/found  lists found for the theme tags (?tags=)
 *   GET  /program/:id/search lists matching ?q= for the row's source
 *   GET  /program/:id/missing titles of the current list (?url=) not in Plex
 *   POST /program/:id/missing { url, tmdbIds } add them to Radarr/Sonarr
 *
 * The JSON is meant to be edited by hand or generated (e.g. by an AI) and
 * sent back with PUT.
 */

const PROGRAMMABLE_TYPES = ['letterboxd', 'mdblist'];
const DAY_MS = 24 * 60 * 60 * 1000;

interface ConfigLike {
  id: string;
  name: string;
  type?: string;
  subtype?: string;
  libraryId?: string | string[];
  libraryName?: string;
  randomTheme?: string;
  program?: CollectionProgram;
  isActive?: boolean;
  template?: string;
  lastRandomUrl?: string;
  lastRandomTitle?: string;
  ownLists?: OwnList[];
  ownListsOnly?: boolean;
  ownListsInOrder?: boolean;
  favoriteShare?: number;
  likedLists?: OwnList[];
  nextRandomUrl?: string;
  nextRandomTitle?: string;
  customSyncSchedule?: {
    enabled?: boolean;
    scheduleType?: string;
    preset?: string;
    [key: string]: unknown;
  };
  programLabel?: string;
  lastRandomDrawnAt?: string;
  lastSyncedAt?: string;
  blockedLists?: string[];
  randomListHistory?: { url: string; usedAt: string; title?: string }[];
  lastSyncError?: string;
  lastSyncErrorAt?: string;
  hubTitleStale?: string;

  timeRestriction?: {
    alwaysActive?: boolean;
    weeklySchedule?: Record<string, boolean>;
    [key: string]: unknown;
  };
}

const WEEKDAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

/** Weekdays the row is on (index = Date.getDay()), null when every day */
function activeWeekdays(c: ConfigLike): boolean[] | null {
  const t = c.timeRestriction;
  if (!t || t.alwaysActive !== false || !t.weeklySchedule) return null;
  return WEEKDAYS.map((d) => t.weeklySchedule?.[d] !== false);
}

/** The row's hours, null when it runs all day */
function activeHours(c: ConfigLike): { start: string; end: string } | null {
  const t = c.timeRestriction;
  const w = t?.timeWindow as { start?: string; end?: string } | undefined;
  if (!t || t.alwaysActive !== false || !w?.start || !w?.end) return null;
  return { start: w.start, end: w.end };
}

interface OwnList {
  url: string;
  title?: string;
  tags?: string[];
}

class ProgramValidationError extends Error {}

const LIST_URL =
  /^https:\/\/(www\.)?(letterboxd\.com|mdblist\.com|themoviedb\.org\/list)\/\S+$/i;

/** Same list whatever the slash or case */
const sameListKey = (url: string) =>
  url.trim().replace(/\/+$/, '').toLowerCase();

function validateOwnLists(input: unknown): OwnList[] {
  if (!Array.isArray(input)) {
    throw new ProgramValidationError('ownLists must be an array');
  }
  return input.map((raw) => {
    const l = (raw ?? {}) as Record<string, unknown>;
    const url = String(l.url ?? '').trim();
    if (!LIST_URL.test(url)) {
      throw new ProgramValidationError(
        `Not a Letterboxd, MDBList or TMDB list URL: ${url}`
      );
    }
    const tags = Array.isArray(l.tags)
      ? l.tags.map((t) => String(t).trim()).filter(Boolean)
      : [];
    const title = String(l.title ?? '').trim();
    return {
      url,
      ...(title && { title }),
      ...(tags.length > 0 && { tags }),
    };
  });
}

/** Every theme tag a row can draw with (default, rotation, events) */
function allThemeTags(c: ConfigLike): string[] {
  const themes = [
    c.randomTheme ?? '',
    ...(c.program?.rotation?.themes ?? []),
    ...(c.program?.events ?? []).map((e) => e.theme),
  ];
  return Array.from(new Set(themes.flatMap((t) => themeTags(t ?? ''))));
}

const isProgrammable = (c: ConfigLike) =>
  c.subtype === 'random' && PROGRAMMABLE_TYPES.includes(c.type ?? '');

function validateProgram(input: unknown): CollectionProgram | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new ProgramValidationError('program must be an object');
  }
  const raw = input as Record<string, unknown>;
  const program: CollectionProgram = {};

  if (raw.rotation !== undefined && raw.rotation !== null) {
    const r = raw.rotation as Record<string, unknown>;
    if (
      !Array.isArray(r.themes) ||
      r.themes.some((t) => typeof t !== 'string')
    ) {
      throw new ProgramValidationError(
        'rotation.themes must be a string array'
      );
    }
    const everyDays = Number(r.everyDays ?? 7);
    if (!Number.isFinite(everyDays) || everyDays < 1) {
      throw new ProgramValidationError('rotation.everyDays must be >= 1');
    }
    if (r.anchor !== undefined && isNaN(Date.parse(String(r.anchor)))) {
      throw new ProgramValidationError('rotation.anchor must be a date');
    }
    const themes = (r.themes as string[]).map((t) => t.trim()).filter(Boolean);
    if (themes.length > 0) {
      program.rotation = {
        themes,
        everyDays: Math.floor(everyDays),
        ...(r.anchor !== undefined && { anchor: String(r.anchor) }),
        ...(r.shuffle === true && { shuffle: true }),
      };
      const cur = r.current as { theme?: unknown; period?: unknown } | null;
      if (
        cur &&
        typeof cur.theme === 'string' &&
        Number.isInteger(cur.period) &&
        themes.includes(cur.theme.trim())
      ) {
        program.rotation.current = {
          theme: cur.theme.trim(),
          period: cur.period as number,
        };
      }
    }
  }

  if (raw.events !== undefined && raw.events !== null) {
    if (!Array.isArray(raw.events)) {
      throw new ProgramValidationError('events must be an array');
    }
    program.events = raw.events.map((e, i): ProgramEvent => {
      const ev = (e ?? {}) as Record<string, unknown>;
      const start = String(ev.start ?? '').trim();
      const end = String(ev.end ?? ev.start ?? '').trim();
      if (!isValidDaySpec(start) || !isValidDaySpec(end)) {
        throw new ProgramValidationError(
          `events[${i}]: invalid day (use 24-12, easter-2, advent1, ...)`
        );
      }
      return {
        name: String(ev.name ?? '').trim(),
        start,
        end,
        theme: String(ev.theme ?? '').trim(),
      };
    });
    if (program.events.length === 0) delete program.events;
  }
  return program;
}

function timeline(config: ConfigLike, from: number, days: number) {
  const segments: {
    from: string;
    to: string;
    theme: string | null;
    source: string | null;
    eventName?: string;
  }[] = [];
  for (let i = 0; i < days; i++) {
    const day = new Date(from + i * DAY_MS);
    // resolveActiveTheme works on local calendar days
    const local = new Date(
      day.getUTCFullYear(),
      day.getUTCMonth(),
      day.getUTCDate(),
      12
    );
    const active = resolveActiveTheme(
      config.program,
      config.randomTheme,
      local
    );
    const iso = day.toISOString().slice(0, 10);
    const last = segments[segments.length - 1];
    const theme = active?.theme ?? null;
    const source = active?.source ?? null;
    if (
      last &&
      last.theme === theme &&
      last.source === source &&
      last.eventName === active?.eventName
    ) {
      last.to = iso;
    } else {
      segments.push({
        from: iso,
        to: iso,
        theme,
        source,
        ...(active?.eventName && { eventName: active.eventName }),
      });
    }
  }
  return segments;
}

/** Name as Plex shows it today (templates resolved) */
function displayName(c: ConfigLike): string {
  if (
    c.template === 'DYNAMIC_RANDOM_TITLE' ||
    c.name === 'DYNAMIC_RANDOM_TITLE'
  ) {
    return (
      c.lastRandomTitle ||
      (c.name !== 'DYNAMIC_RANDOM_TITLE' && c.name) ||
      'Random list'
    );
  }
  if (!c.name) return 'Random list';
  return applyThemeToTitle(c.name, c.program, c.randomTheme);
}

function summary(c: ConfigLike) {
  return {
    id: c.id,
    name: c.name,
    displayName: displayName(c),
    type: c.type,
    libraryName: c.libraryName,
    libraryId: c.libraryId,
    media:
      getSettings().plex.libraries?.find((l) => l.key === String(c.libraryId))
        ?.type === 'show'
        ? 'tv'
        : 'movie',
    weekdays: activeWeekdays(c),
    hours: activeHours(c),
    current: c.lastRandomUrl
      ? { url: c.lastRandomUrl, title: c.lastRandomTitle ?? '' }
      : null,
    // Picked by hand ("Show now"), waiting for the row's next sync
    next: c.nextRandomUrl
      ? { url: c.nextRandomUrl, title: c.nextRandomTitle ?? '' }
      : null,
    syncing: IndividualCollectionScheduler.isCollectionSyncing(c.id),
    // Picked but not in Plex yet
    drawing:
      !!c.lastRandomDrawnAt &&
      (!c.lastSyncedAt ||
        Date.parse(c.lastSyncedAt) < Date.parse(c.lastRandomDrawnAt)),
    ownLists: c.ownLists ?? [],
    ownListsOnly: !!c.ownListsOnly,
    ownListsInOrder: !!c.ownListsInOrder,
    // How often the row draws a new list: its own schedule, else every sync
    newListEvery: newListEvery(c),
    favoriteShare: c.favoriteShare ?? 33,
    likedLists: c.likedLists ?? [],
    label: c.programLabel ?? '',
    blockedLists: c.blockedLists ?? [],
    title:
      c.template === 'DYNAMIC_RANDOM_TITLE' ? '' : c.template || c.name || '',
    randomTheme: c.randomTheme ?? '',
    program: c.program ?? {},
    eventOnly: isEventOnlyProgram(c.program, c.randomTheme),
    // Lists the row showed before, newest first
    history: (c.randomListHistory ?? [])
      .slice(-HISTORY_SHOWN)
      .reverse()
      .map((h) => ({ url: h.url, title: h.title ?? '', at: h.usedAt })),
    problem: rowProblem(c),
  };
}

const HISTORY_SHOWN = 12;

/** Something on the row that needs a look: failed sync, stale Plex title */
function rowProblem(c: ConfigLike): string | null {
  if (c.lastSyncError) return `Last sync failed: ${c.lastSyncError}`;
  if (c.hubTitleStale) {
    return `Plex still shows an old title instead of "${c.hubTitleStale}"`;
  }
  return null;
}

const NEW_LIST_PRESETS: Record<string, string> = { day: '1d', week: '1w' };

function newListEvery(c: ConfigLike): 'sync' | 'day' | 'week' | 'custom' {
  const s = c.customSyncSchedule;
  if (!s?.enabled) return 'sync';
  if (s.scheduleType === 'preset' && s.preset === '1d') return 'day';
  if (s.scheduleType === 'preset' && s.preset === '1w') return 'week';
  return 'custom';
}

/** Days a row is on (Sunday first), or null for every day */
const EVERY_DAY = Object.fromEntries(WEEKDAYS.map((d) => [d, true]));

function applyWeekdays(updated: ConfigLike, days: unknown): void {
  if (days === null) {
    const previous = updated.timeRestriction ?? {};
    updated.timeRestriction = {
      ...previous,
      weeklySchedule: EVERY_DAY,
      // Hours alone still restrict the row
      alwaysActive: !previous.timeWindow,
    };
  } else if (
    Array.isArray(days) &&
    days.length === 7 &&
    days.every((d) => typeof d === 'boolean')
  ) {
    const previous = updated.timeRestriction ?? {};
    updated.timeRestriction = {
      ...previous,
      alwaysActive: false,
      weeklySchedule: Object.fromEntries(
        WEEKDAYS.map((d, i) => [d, days[i] as boolean])
      ),
      // Hidden on days it is off, unless configured otherwise before
      ...(previous.inactiveVisibilityConfig === undefined &&
        previous.removeFromPlexWhenInactive === undefined && {
          inactiveVisibilityConfig: {
            usersHome: false,
            serverOwnerHome: false,
            libraryRecommended: false,
          },
        }),
    };
  } else {
    throw new ProgramValidationError(
      'weekdays must be null or 7 booleans (Sunday first)'
    );
  }
}

/** {start, end} "HH:MM" limits the row to these hours, null lifts that */
function applyHours(updated: ConfigLike, hours: unknown): void {
  const previous = updated.timeRestriction ?? {};
  if (hours === null) {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { timeWindow: _dropped, ...rest } = previous;
    const days = Object.values(rest.weeklySchedule ?? {});
    const dates = (rest.dateRanges as unknown[] | undefined)?.length ?? 0;
    updated.timeRestriction = {
      ...rest,
      alwaysActive:
        rest.alwaysActive !== false || (!dates && days.every(Boolean)),
    };
    return;
  }
  const h = hours as { start?: unknown; end?: unknown };
  const start = typeof h?.start === 'string' ? h.start.trim() : '';
  const end = typeof h?.end === 'string' ? h.end.trim() : '';
  if (
    TimeRestrictionUtils.parseClock(start) === null ||
    TimeRestrictionUtils.parseClock(end) === null ||
    start === end
  ) {
    throw new ProgramValidationError(
      'hours must be null or {start, end} as two different HH:MM times'
    );
  }
  const keepDays = previous.alwaysActive === false && previous.weeklySchedule;
  updated.timeRestriction = {
    ...previous,
    alwaysActive: false,
    weeklySchedule: keepDays ? previous.weeklySchedule : EVERY_DAY,
    timeWindow: { start, end },
    // Hidden outside its hours, unless configured otherwise before
    ...(previous.inactiveVisibilityConfig === undefined &&
      previous.removeFromPlexWhenInactive === undefined && {
        inactiveVisibilityConfig: {
          usersHome: false,
          serverOwnerHome: false,
          libraryRecommended: false,
        },
      }),
  };
}

function applyUpdate(
  id: string,
  body: Record<string, unknown>
): ReturnType<typeof summary> {
  const settings = getSettings();
  const configs = settings.plex.collectionConfigs as unknown as ConfigLike[];
  const index = configs.findIndex((c) => c.id === id);
  if (index === -1)
    throw new ProgramValidationError(`Unknown collection ${id}`);
  if (!isProgrammable(configs[index])) {
    throw new ProgramValidationError(
      `${configs[index].name} is not a random Letterboxd or MDBList collection`
    );
  }
  const updated: ConfigLike = { ...configs[index] };
  if (body.randomTheme !== undefined) {
    updated.randomTheme = String(body.randomTheme ?? '').trim();
  }
  if (body.program !== undefined) {
    const before = resolveActiveTheme(updated.program, updated.randomTheme);
    updated.program = validateProgram(body.program) ?? {};
    // Editing the rotation keeps today's theme until the next change
    const rotation = updated.program.rotation;
    const asked = (body.program as { rotation?: { current?: unknown } })
      ?.rotation?.current;
    // "Play now" counts for the server's current period, whatever the
    // browser computed
    if (rotation?.current && asked) {
      rotation.current.period = rotationPeriod(rotation, localDay(new Date()));
    }
    if (
      rotation &&
      !asked &&
      before?.source === 'rotation' &&
      rotation.themes.includes(before.theme)
    ) {
      rotation.current = {
        theme: before.theme,
        period: rotationPeriod(rotation, localDay(new Date())),
      };
    }
    // The page draws right after saving: the theme watcher needn't again
    (updated as { lastProgramThemeKey?: string }).lastProgramThemeKey =
      programThemeKey(updated);
  }
  if (body.ownLists !== undefined) {
    updated.ownLists = validateOwnLists(body.ownLists);
  }
  if (body.label !== undefined) {
    if (typeof body.label !== 'string' || body.label.length > 100) {
      throw new ProgramValidationError('label must be a short text');
    }
    updated.programLabel = body.label.trim() || undefined;
  }
  if (body.ownListsInOrder !== undefined) {
    updated.ownListsInOrder = body.ownListsInOrder === true;
  }
  if (body.ownListsOnly !== undefined) {
    updated.ownListsOnly = body.ownListsOnly === true;
  }
  if (body.newListEvery !== undefined && body.newListEvery !== 'custom') {
    const every = String(body.newListEvery);
    if (every === 'sync') {
      if (updated.customSyncSchedule?.enabled) {
        updated.customSyncSchedule = {
          ...updated.customSyncSchedule,
          enabled: false,
        };
      }
    } else if (NEW_LIST_PRESETS[every]) {
      if (newListEvery(updated) !== every) {
        // A fresh schedule: the scheduler counts it from now
        updated.customSyncSchedule = {
          enabled: true,
          scheduleType: 'preset',
          preset: NEW_LIST_PRESETS[every],
          startNow: true,
        };
      }
    } else {
      throw new ProgramValidationError(
        'newListEvery must be sync, day or week'
      );
    }
  }
  if (body.showNow !== undefined) {
    const url = typeof body.showNow === 'string' ? body.showNow.trim() : '';
    if (!LIST_URL.test(url)) {
      throw new ProgramValidationError('showNow must be a list URL');
    }
    if (!url.toLowerCase().includes(`${updated.type}.com`)) {
      throw new ProgramValidationError(
        `This row draws ${updated.type} lists only`
      );
    }
    updated.nextRandomUrl = url;
    const title = String(body.showNowTitle ?? '').trim();
    if (title) updated.nextRandomTitle = title;
    else delete updated.nextRandomTitle;
  }
  // 👍 "again": the list comes back under the theme it plays for now
  if (body.like !== undefined || body.unlike !== undefined) {
    const raw = body.like ?? body.unlike;
    const url = typeof raw === 'string' ? raw.trim() : '';
    if (!LIST_URL.test(url)) {
      throw new ProgramValidationError('like must be a list URL');
    }
    const key = sameListKey(url);
    const rest = (updated.likedLists ?? []).filter(
      (l) => sameListKey(l.url) !== key
    );
    if (body.like !== undefined) {
      const theme = resolveActiveTheme(
        updated.program,
        updated.randomTheme
      )?.theme;
      const tags = theme ? themeTags(theme) : [];
      const title = String(body.title ?? '').trim();
      rest.push({
        url,
        ...(title && { title }),
        ...(tags.length > 0 && { tags }),
      });
    }
    updated.likedLists = rest;
  }
  if (body.favoriteShare !== undefined) {
    const share = Number(body.favoriteShare);
    if (!Number.isFinite(share) || share < 0 || share > 100) {
      throw new ProgramValidationError('favoriteShare must be 0 to 100');
    }
    updated.favoriteShare = Math.round(share);
  }
  if (body.blockedLists !== undefined) {
    if (
      !Array.isArray(body.blockedLists) ||
      body.blockedLists.some((u) => typeof u !== 'string')
    ) {
      throw new ProgramValidationError('blockedLists must be a string array');
    }
    updated.blockedLists = (body.blockedLists as string[])
      .map((u) => u.trim())
      .filter(Boolean);
  }
  if (body.title !== undefined) {
    const title = String(body.title ?? '').trim();
    if (title) {
      updated.template = title;
      updated.name = title;
    } else {
      updated.template = 'DYNAMIC_RANDOM_TITLE';
    }
  }
  if (body.weekdays !== undefined) applyWeekdays(updated, body.weekdays);
  if (body.hours !== undefined) applyHours(updated, body.hours);
  configs[index] = updated;
  return summary(updated);
}

const programRoutes = Router();

programRoutes.get('/', (req, res) => {
  const days = Math.min(730, Math.max(1, Number(req.query.days) || 365));
  const now = new Date();
  const from = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const settings = getSettings();
  setSeasonMode(settings.main?.programSeasons);
  const configs = settings.plex.collectionConfigs as unknown as ConfigLike[];
  return res.json({
    from: new Date(from).toISOString().slice(0, 10),
    days,
    seasons: getSeasonMode(),
    collections: configs.filter(isProgrammable).map((c) => ({
      ...summary(c),
      timeline: timeline(c, from, days),
    })),
  });
});

programRoutes.put('/', (req, res) => {
  const list = (req.body as { collections?: unknown })?.collections;
  if (!Array.isArray(list)) {
    return res.status(400).json({ message: 'collections must be an array' });
  }
  try {
    // Validate everything before saving anything
    const settings = getSettings();
    const before = JSON.stringify(settings.plex.collectionConfigs);
    try {
      const results = list.map((entry) => {
        const e = (entry ?? {}) as Record<string, unknown>;
        return applyUpdate(String(e.id ?? ''), e);
      });
      settings.save();
      return res.json({ collections: results });
    } catch (error) {
      settings.plex.collectionConfigs = JSON.parse(before);
      throw error;
    }
  } catch (error) {
    if (error instanceof ProgramValidationError) {
      return res.status(400).json({ message: error.message });
    }
    throw error;
  }
});

/** Lists re-tagged or blocked for every row */
programRoutes.get('/lists', async (_req, res) => {
  const { RandomListManager } = await import(
    '@server/lib/collections/utils/RandomListManager'
  );
  return res.json({
    lists: Object.values(RandomListManager.readListLibrary()),
  });
});

programRoutes.put('/lists', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const url = typeof body.url === 'string' ? body.url.trim() : '';
  if (!LIST_URL.test(url)) {
    return res.status(400).json({ message: 'Invalid list URL' });
  }
  if (
    typeof body.when === 'string' &&
    body.when.trim() &&
    !parseListWhen(body.when)
  ) {
    return res
      .status(400)
      .json({ message: 'when must be a season or a range like 01-09..30-11' });
  }
  if (
    body.tags !== undefined &&
    (!Array.isArray(body.tags) || body.tags.some((t) => typeof t !== 'string'))
  ) {
    return res.status(400).json({ message: 'tags must be a list of strings' });
  }
  const { RandomListManager } = await import(
    '@server/lib/collections/utils/RandomListManager'
  );
  const entry = await RandomListManager.updateListLibrary(url, {
    title: typeof body.title === 'string' ? body.title : undefined,
    tags: body.tags as string[] | undefined,
    blocked: typeof body.blocked === 'boolean' ? body.blocked : undefined,
    mediatype:
      body.mediatype === 'movie' || body.mediatype === 'show'
        ? body.mediatype
        : undefined,
    when: typeof body.when === 'string' ? body.when : undefined,
  });
  return res.json({ entry });
});

/** Tags and how many lists each pool holds */
programRoutes.get('/tags', async (_req, res) => {
  const { RandomListManager } = await import(
    '@server/lib/collections/utils/RandomListManager'
  );
  const tags = RandomListManager.getTagOverview();
  // Tags a row uses count as known even before their pool is fetched
  const known = new Set(tags.map((t) => t.tag));
  const configs = getSettings().plex
    .collectionConfigs as unknown as ConfigLike[];
  for (const c of configs.filter(isProgrammable)) {
    for (const tag of allThemeTags(c)) {
      if (known.has(tag)) continue;
      known.add(tag);
      tags.push({ tag, count: RandomListManager.getTagLists(tag).length });
    }
  }
  tags.sort((x, y) => x.tag.localeCompare(y.tag));
  return res.json({ tags });
});

/** The lists of one tag; ?fetch=1 looks them up first (can take a minute) */
programRoutes.get('/tags/:tag', async (req, res) => {
  const tag = themeTags(req.params.tag)[0];
  if (!tag) return res.status(400).json({ message: 'Invalid tag' });
  const { RandomListManager } = await import(
    '@server/lib/collections/utils/RandomListManager'
  );
  if (req.query.fetch === '1') await RandomListManager.fetchTag(tag);
  return res.json({ tag, lists: RandomListManager.getTagLists(tag) });
});

/** The real title of a pasted list link */
programRoutes.get('/list-title', async (req, res) => {
  const url = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!LIST_URL.test(url)) {
    return res.status(400).json({ message: 'Invalid list URL' });
  }
  const { RandomListManager } = await import(
    '@server/lib/collections/utils/RandomListManager'
  );
  return res.json({ title: await RandomListManager.listTitle(url) });
});

/** Search both sources: Letterboxd tag pages and MDBList (?media=movie|tv) */
programRoutes.get('/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const media =
    req.query.media === 'movie' || req.query.media === 'tv'
      ? req.query.media
      : undefined;
  const { RandomListManager } = await import(
    '@server/lib/collections/utils/RandomListManager'
  );
  try {
    const [letterboxd, mdblist] = await Promise.all([
      media === 'tv'
        ? []
        : RandomListManager.searchLists('letterboxd', q).catch(() => []),
      RandomListManager.searchLists('mdblist', q, media).catch(() => []),
    ]);
    return res.json({ lists: [...letterboxd, ...mdblist] });
  } catch (error) {
    return res.status(502).json({
      message: error instanceof Error ? error.message : 'Search failed',
    });
  }
});

async function rowContext(id: string) {
  const configs = getSettings().plex
    .collectionConfigs as unknown as ConfigLike[];
  const config = configs.find((c) => c.id === id);
  if (!config || !isProgrammable(config)) return null;
  const { getMediaTypeFromLibrary } = await import(
    '@server/lib/collections/core/CollectionUtilities'
  );
  return {
    config,
    source: (config.type === 'mdblist' ? 'mdblist' : 'letterboxd') as
      | 'mdblist'
      | 'letterboxd',
    media: getMediaTypeFromLibrary(config.libraryId as string),
  };
}

/** Lists found for the row's theme tags, or for ?tags=a,b (an event) */
programRoutes.get('/:id/found', async (req, res) => {
  const row = await rowContext(req.params.id);
  if (!row) return res.status(404).json({ message: 'Collection not found' });
  const { RandomListManager } = await import(
    '@server/lib/collections/utils/RandomListManager'
  );
  const tags =
    typeof req.query.tags === 'string'
      ? themeTags(req.query.tags)
      : allThemeTags(row.config);
  return res.json({
    lists: RandomListManager.getFoundThemeLists(row.source, tags, row.media),
  });
});

/** Search lists for this row's source and media type */
programRoutes.get('/:id/search', async (req, res) => {
  const row = await rowContext(req.params.id);
  if (!row) return res.status(404).json({ message: 'Collection not found' });
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const { RandomListManager } = await import(
    '@server/lib/collections/utils/RandomListManager'
  );
  try {
    return res.json({
      lists: await RandomListManager.searchLists(row.source, q, row.media),
    });
  } catch (error) {
    return res.status(502).json({
      message: error instanceof Error ? error.message : 'Search failed',
    });
  }
});

/** Titles of the row's list (or ?url=) that are not in the library */
programRoutes.get('/:id/missing', async (req, res) => {
  const row = await rowContext(req.params.id);
  if (!row) return res.status(404).json({ message: 'Collection not found' });
  const { getMissingForRow } = await import(
    '@server/lib/collections/program/missingItems'
  );
  try {
    return res.json(
      await getMissingForRow(
        req.params.id,
        typeof req.query.url === 'string' ? req.query.url : undefined,
        req.query.fresh === '1'
      )
    );
  } catch (error) {
    return res.status(502).json({
      message:
        error instanceof Error ? error.message : 'Could not read the list',
    });
  }
});

/** Add picked titles of the row's list to Radarr/Sonarr: { url, tmdbIds } */
programRoutes.post('/:id/missing', async (req, res) => {
  const row = await rowContext(req.params.id);
  if (!row) return res.status(404).json({ message: 'Collection not found' });
  const body = (req.body ?? {}) as { url?: unknown; tmdbIds?: unknown };
  const tmdbIds = Array.isArray(body.tmdbIds)
    ? body.tmdbIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  if (typeof body.url !== 'string' || !body.url || tmdbIds.length === 0) {
    return res.status(400).json({ message: 'url and tmdbIds are required' });
  }
  const { addMissingForRow } = await import(
    '@server/lib/collections/program/missingItems'
  );
  try {
    return res.json(await addMissingForRow(req.params.id, body.url, tmdbIds));
  } catch (error) {
    return res.status(502).json({
      message: error instanceof Error ? error.message : 'Could not add titles',
    });
  }
});

programRoutes.get('/:id', (req, res) => {
  const configs = getSettings().plex
    .collectionConfigs as unknown as ConfigLike[];
  const config = configs.find((c) => c.id === req.params.id);
  if (!config || !isProgrammable(config)) {
    return res.status(404).json({ message: 'Collection not found' });
  }
  return res.json(summary(config));
});

/** Seasons by whole months or by equinox and solstice */
programRoutes.put('/seasons', (req, res) => {
  const mode = (req.body as { seasons?: unknown })?.seasons;
  if (mode !== 'meteorological' && mode !== 'astronomical') {
    return res
      .status(400)
      .json({ message: 'seasons must be meteorological or astronomical' });
  }
  const settings = getSettings();
  settings.main.programSeasons = mode;
  settings.save();
  setSeasonMode(mode);
  return res.json({ seasons: mode });
});

programRoutes.put('/:id', (req, res) => {
  try {
    const result = applyUpdate(
      req.params.id,
      (req.body ?? {}) as Record<string, unknown>
    );
    getSettings().save();
    // A changed "new list every" needs the row's sync job rescheduled
    if (req.body?.newListEvery !== undefined) {
      import('@server/lib/collections/services/IndividualCollectionScheduler')
        .then(({ IndividualCollectionScheduler }) =>
          IndividualCollectionScheduler.reconcileJobs()
        )
        .catch(() => undefined);
    }
    return res.json(result);
  } catch (error) {
    if (error instanceof ProgramValidationError) {
      return res.status(400).json({ message: error.message });
    }
    throw error;
  }
});

/** Days of any collection row (fixed rows too); every day = null */
programRoutes.put('/:id/days', (req, res) => {
  const settings = getSettings();
  const configs = settings.plex.collectionConfigs as unknown as ConfigLike[];
  const index = configs.findIndex((c) => c.id === req.params.id);
  if (index === -1) {
    return res.status(404).json({ message: 'Collection not found' });
  }
  try {
    const updated: ConfigLike = { ...configs[index] };
    applyWeekdays(updated, req.body?.weekdays);
    configs[index] = updated;
    settings.save();
    return res.json({ id: updated.id, weekdays: activeWeekdays(updated) });
  } catch (error) {
    if (error instanceof ProgramValidationError) {
      return res.status(400).json({ message: error.message });
    }
    throw error;
  }
});

export default programRoutes;

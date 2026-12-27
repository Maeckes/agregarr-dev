import PlexAPI from '@server/api/plexapi';
import TheMovieDb from '@server/api/themoviedb';
import { getRepository } from '@server/datasource';
import { User } from '@server/entity/User';
import type { MissingItem } from '@server/lib/collections/core/types';
import type {
  CollectionConfig,
  RadarrSettings,
  SonarrSettings,
} from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import fs from 'fs';

/**
 * Titles of a row's list that are not in the Plex library, with ratings, so
 * the user can pick which ones to add to Radarr (movies) or Sonarr (series).
 */

export interface ListMissingItem {
  tmdbId: number;
  tvdbId?: number;
  imdbId?: string;
  title: string;
  year?: number;
  /** Position in the list (1-based) */
  position: number;
  poster?: string;
  imdbRating?: number | null;
  imdbVotes?: number | null;
  /** Letterboxd average, 0.5-5 (movies on Letterboxd lists only) */
  letterboxdRating?: number | null;
  tmdbRating?: number | null;
  letterboxdUrl?: string;
  /** Already in Radarr/Sonarr (maybe still downloading) */
  inArr: boolean;
}

export interface ListMissingResult {
  url: string;
  arr: 'radarr' | 'sonarr';
  /** No Radarr/Sonarr server is set up */
  arrMissing: boolean;
  /** Picked titles are requested in Seerr when it is set up */
  via: 'seerr' | 'radarr' | 'sonarr';
  total: number;
  inLibrary: number;
  items: ListMissingItem[];
}

interface RawItem {
  tmdbId: number;
  tvdbId?: number;
  imdbId?: string;
  title: string;
  year?: number;
  position: number;
  letterboxdUrl?: string;
}

const RATING_TTL = 30 * 24 * 60 * 60 * 1000;
/** Film pages fetched per dialog open for Letterboxd ratings (cached after) */
const MAX_FILM_PAGES = 30;
/** Only the best titles by IMDb get a Letterboxd rating */
const LETTERBOXD_RATED_TOP = 30;
const FAILED_TTL = 24 * 60 * 60 * 1000;

function rowMedia(config: CollectionConfig): 'movie' | 'tv' {
  const libraries = getSettings().plex.libraries || [];
  const lib = libraries.find((l) => l.key === String(config.libraryId));
  return lib?.type === 'show' ? 'tv' : 'movie';
}

async function getLibraryTmdbIds(media: 'movie' | 'tv'): Promise<Set<number>> {
  const admin = await getRepository(User).findOne({
    select: { id: true, plexToken: true },
    where: { id: 1 },
  });
  if (!admin?.plexToken) throw new Error('Plex authentication not configured');
  const { libraryCacheService } = await import(
    '@server/lib/collections/services/LibraryCacheService'
  );
  const cache = await libraryCacheService.getCache(
    new PlexAPI({ plexToken: admin.plexToken })
  );
  const plexType = media === 'tv' ? 'show' : 'movie';
  const ids = new Set<number>();
  for (const items of Object.values(cache)) {
    for (const item of items) {
      if (item.type && item.type !== plexType) continue;
      const tmdb = item.Guid?.find((g) => g.id?.startsWith('tmdb://'));
      const id = tmdb ? Number(tmdb.id.slice('tmdb://'.length)) : NaN;
      if (!isNaN(id)) ids.add(id);
    }
  }
  return ids;
}

/** Every title of the list, resolved to TMDB ids, in list order */
async function fetchListItems(
  config: CollectionConfig,
  url: string,
  media: 'movie' | 'tv'
): Promise<RawItem[]> {
  const temp = {
    ...config,
    subtype: 'custom',
    maxItems: 0,
    template: undefined,
    // TMDB search is enough here: no film page per uncertain title
    skipFilmPages: true,
  } as unknown as CollectionConfig;
  if (/letterboxd\.com/i.test(url)) {
    const { LetterboxdCollectionSync } = await import(
      '@server/lib/collections/sources/letterboxd'
    );
    (temp as { letterboxdCustomListUrl?: string }).letterboxdCustomListUrl =
      url;
    const data = await new LetterboxdCollectionSync().fetchSourceData(temp);
    return data
      .map((d, i) => ({ d, i }))
      .filter(({ d }) => d.mediaType === media)
      .map(({ d, i }) => ({
        tmdbId: d.tmdbId,
        title: d.title,
        year: d.year || undefined,
        position: i + 1,
        letterboxdUrl: d.letterboxdUrl,
      }));
  }
  const { MDBListCollectionSync } = await import(
    '@server/lib/collections/sources/mdblist'
  );
  (temp as { mdblistCustomListUrl?: string }).mdblistCustomListUrl = url;
  const data = await new MDBListCollectionSync().fetchSourceData(temp);
  return data
    .map(({ item }, i) => ({
      tmdbId: item.id,
      tvdbId: (item as { tvdb_id?: number | null }).tvdb_id || undefined,
      imdbId: (item as { imdb_id?: string }).imdb_id || undefined,
      title: item.title,
      year: item.release_year || undefined,
      position: i + 1,
    }))
    .filter((i) => !!i.tmdbId);
}

async function inParallel<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>
): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++];
        await fn(item);
      }
    })
  );
}

// --- Letterboxd ratings (film pages), cached on disk -----------------------

type RatingCache = Record<
  string,
  { r: number | null; at: number; failed?: boolean }
>;

async function ratingCacheFile(): Promise<string | null> {
  const { RandomListManager } = await import(
    '@server/lib/collections/utils/RandomListManager'
  );
  return RandomListManager.dataFile('letterboxd-ratings.json');
}

function readRatingCache(file: string | null): RatingCache {
  if (!file || !fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as RatingCache;
  } catch {
    return {};
  }
}

/** "4.51 out of 5" (meta) or JSON-LD aggregateRating */
export function parseLetterboxdRating(html: string): number | null {
  const meta = html.match(
    /name="twitter:data2" content="([\d.]+) out of 5"/
  )?.[1];
  const ld = html.match(/"aggregateRating":\{[^}]*"ratingValue":([\d.]+)/)?.[1];
  const value = Number(meta ?? ld);
  return value > 0 && value <= 5 ? Math.round(value * 100) / 100 : null;
}

async function fetchFilmPage(url: string): Promise<string> {
  if (getSettings().main.letterboxdUsePlainHttp ?? true) {
    const { LetterboxdHttpClient } = await import(
      '@server/lib/collections/utils/LetterboxdHttpClient'
    );
    return LetterboxdHttpClient.fetchPage(url);
  }
  const { CloudflareSolver } = await import(
    '@server/lib/collections/utils/CloudflareSolver'
  );
  return CloudflareSolver.fetchPage(url);
}

/** Rated titles first: the dialog sorts by rating, the rest can wait */
function ratingCandidates(
  items: ListMissingItem[],
  skip?: Set<number>
): ListMissingItem[] {
  return (
    items
      // Titles already in Radarr need no rating
      .filter((i) => !!i.letterboxdUrl && !skip?.has(i.tmdbId))
      .sort(
        (a, b) =>
          (b.imdbRating ?? -1) - (a.imdbRating ?? -1) ||
          (b.imdbVotes ?? 0) - (a.imdbVotes ?? 0)
      )
      .slice(0, LETTERBOXD_RATED_TOP)
  );
}

async function addLetterboxdRatings(
  items: ListMissingItem[],
  limit: number,
  skip?: Set<number>
): Promise<void> {
  const file = await ratingCacheFile();
  const cache = readRatingCache(file);
  const now = Date.now();
  for (const item of items) {
    if (!item.letterboxdUrl) continue;
    const hit = cache[item.letterboxdUrl];
    if (hit && now - hit.at < (hit.failed ? FAILED_TTL : RATING_TTL)) {
      item.letterboxdRating = hit.r;
    }
  }
  // Each film page goes through the Cloudflare solver (a browser): only the
  // best rated titles by IMDb, a few at a time
  const todo = ratingCandidates(items, skip)
    .filter((i) => i.letterboxdRating === undefined)
    .slice(0, limit);
  if (todo.length === 0) return;
  await inParallel(todo, 2, async (item) => {
    const url = item.letterboxdUrl as string;
    try {
      const html = await fetchFilmPage(url);
      item.letterboxdRating = parseLetterboxdRating(html);
      cache[url] = { r: item.letterboxdRating, at: Date.now() };
    } catch (error) {
      // Don't ask again for a day
      item.letterboxdRating = null;
      cache[url] = { r: null, at: Date.now(), failed: true };
      logger.debug(`Letterboxd rating failed for ${url}`, {
        label: 'Program Missing',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
  if (file) {
    try {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cache));
      fs.renameSync(tmp, file);
    } catch {
      // Only a cache
    }
  }
}

// --- Ratings from MDBList (one request per 200 titles) ----------------------

interface MdbListRating {
  source: string;
  value: number | null;
  score: number | null;
  votes: number | null;
}

/**
 * IMDb and Letterboxd ratings in batches from MDBList (needs its API key).
 * Letterboxd's "score" is 0-100 (the batch "value" is 0-10, not stars).
 */
async function addMdbListRatings(
  items: ListMissingItem[],
  media: 'movie' | 'tv'
): Promise<void> {
  const apiKey = getSettings().mdblist?.apiKey;
  if (!apiKey || items.length === 0) return;
  const { default: axios } = await import('axios');
  const byTmdb = new Map(items.map((i) => [i.tmdbId, i]));
  const ids = Array.from(byTmdb.keys());
  for (let i = 0; i < ids.length; i += 200) {
    try {
      const { data } = await axios.post<
        { ids?: { tmdb?: number }; ratings?: MdbListRating[] }[]
      >(
        `https://api.mdblist.com/tmdb/${media === 'tv' ? 'show' : 'movie'}`,
        { ids: ids.slice(i, i + 200) },
        { params: { apikey: apiKey }, timeout: 30000 }
      );
      for (const entry of Array.isArray(data) ? data : []) {
        const item = entry.ids?.tmdb ? byTmdb.get(entry.ids.tmdb) : undefined;
        if (!item) continue;
        const rating = (source: string) =>
          entry.ratings?.find((r) => r.source === source);
        const lb = rating('letterboxd');
        if (media === 'movie' && lb) {
          item.letterboxdRating =
            lb.score != null ? Math.round(lb.score * 5) / 100 : null;
        }
        const imdb = rating('imdb');
        if (imdb?.value != null && item.imdbRating == null) {
          item.imdbRating = imdb.value;
          item.imdbVotes = imdb.votes;
        }
      }
    } catch (error) {
      logger.debug('MDBList ratings failed', {
        label: 'Program Missing',
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
  }
}

// --- Radarr / Sonarr ------------------------------------------------------

async function arrIds(
  config: CollectionConfig,
  media: 'movie' | 'tv'
): Promise<Set<number> | null> {
  const settings = getSettings();
  const { getRadarrAPI, getSonarrAPI } = await import(
    '@server/lib/collections/services/ArrTagUtils'
  );
  if (media === 'movie') {
    if (!settings.radarr.length) return null;
    const movies = await getRadarrAPI(
      config.directDownloadRadarrServerId
    ).getMovies();
    return new Set(movies.map((m) => m.tmdbId));
  }
  if (!settings.sonarr.length) return null;
  const series = await getSonarrAPI(
    config.directDownloadSonarrServerId
  ).getSeries();
  return new Set(series.map((s) => s.tvdbId));
}

function findRow(configId: string): CollectionConfig {
  const config = (getSettings().plex.collectionConfigs || []).find(
    (c) => c.id === configId
  );
  if (!config) throw new Error('Collection not found');
  return config;
}

// --- List details, cached on disk ------------------------------------------

interface ListDetails {
  at: number;
  /** Titles on the list (of the row's media type) */
  total: number;
  /** Titles that were not in the library when the details were read */
  items: ListMissingItem[];
}

/** List contents change rarely; ratings even less */
const DETAILS_TTL = 7 * 24 * 60 * 60 * 1000;
const DETAILS_MAX = 300;
const detailsJobs = new Map<string, Promise<ListDetails>>();

const detailsKey = (media: string, url: string) =>
  `${media}|${url.replace(/\/+$/, '').toLowerCase()}`;

async function detailsFile(): Promise<string | null> {
  const { RandomListManager } = await import(
    '@server/lib/collections/utils/RandomListManager'
  );
  return RandomListManager.dataFile('list-details.json');
}

function readDetails(file: string | null): Record<string, ListDetails> {
  if (!file || !fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
      string,
      ListDetails
    >;
  } catch {
    return {};
  }
}

async function storeDetails(key: string, details: ListDetails): Promise<void> {
  const file = await detailsFile();
  if (!file) return;
  try {
    const all = { ...readDetails(file), [key]: details };
    const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
    for (const old of keys.slice(DETAILS_MAX)) delete all[old];
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all));
    fs.renameSync(tmp, file);
  } catch (error) {
    logger.debug('Could not store list details', {
      label: 'Program Missing',
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Resolve the whole list and read the ratings of titles not in the library */
async function buildDetails(
  config: CollectionConfig,
  listUrl: string,
  media: 'movie' | 'tv',
  filmPageLimit: number,
  skip?: Set<number>
): Promise<ListDetails> {
  const [raw, library] = await Promise.all([
    fetchListItems(config, listUrl, media),
    getLibraryTmdbIds(media),
  ]);
  const seen = new Set<number>();
  const missing = raw.filter((i) => {
    if (library.has(i.tmdbId) || seen.has(i.tmdbId)) return false;
    seen.add(i.tmdbId);
    return true;
  });

  // Details: poster, IMDb / TVDB ids, TMDB rating
  const tmdb = new TheMovieDb();
  const items: ListMissingItem[] = missing.map((i) => ({ ...i, inArr: false }));
  await inParallel(items, 5, async (item) => {
    try {
      if (media === 'movie') {
        const d = await tmdb.getMovie({ movieId: item.tmdbId });
        item.imdbId = item.imdbId || d.imdb_id || undefined;
        item.poster = d.poster_path;
        item.tmdbRating = d.vote_count > 0 ? d.vote_average : null;
        if (!item.year && d.release_date) {
          item.year = Number(d.release_date.slice(0, 4)) || undefined;
        }
      } else {
        const d = await tmdb.getTvShow({ tvId: item.tmdbId });
        item.imdbId = item.imdbId || d.external_ids?.imdb_id || undefined;
        item.tvdbId = item.tvdbId || d.external_ids?.tvdb_id || undefined;
        item.poster = d.poster_path;
        item.tmdbRating = d.vote_count > 0 ? d.vote_average : null;
      }
    } catch {
      // Keep the title without details
    }
  });

  await Promise.all([
    (async () => {
      const ids = items.map((i) => i.imdbId).filter((x): x is string => !!x);
      if (ids.length === 0) return;
      try {
        const { default: ImdbRatingsAPI } = await import(
          '@server/api/imdbRatings'
        );
        const ratings = await new ImdbRatingsAPI().getRatings(ids);
        const byId = new Map(ratings.map((r) => [r.imdbId, r]));
        for (const item of items) {
          const r = item.imdbId ? byId.get(item.imdbId) : undefined;
          if (r) {
            item.imdbRating = r.rating;
            item.imdbVotes = r.votes;
          }
        }
      } catch (error) {
        logger.debug('IMDb ratings failed', {
          label: 'Program Missing',
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })(),
    Promise.resolve(),
  ]);
  // Letterboxd ratings from MDBList; film pages only for titles it lacks
  await addMdbListRatings(items, media);
  if (media === 'movie') {
    await addLetterboxdRatings(items, filmPageLimit, skip);
  }
  return { at: Date.now(), total: raw.length, items };
}

/** Cached details, or read them once (parallel callers share the work) */
async function listDetails(
  config: CollectionConfig,
  listUrl: string,
  media: 'movie' | 'tv',
  fresh: boolean,
  filmPageLimit: number,
  skip?: Set<number>
): Promise<ListDetails> {
  const key = detailsKey(media, listUrl);
  const running = detailsJobs.get(key);
  if (running) return running;
  if (!fresh) {
    const cached = readDetails(await detailsFile())[key];
    if (cached && Date.now() - cached.at < DETAILS_TTL) {
      // Letterboxd ratings left out last time (limit, errors): fill them in
      if (
        media === 'movie' &&
        filmPageLimit > 0 &&
        ratingCandidates(cached.items, skip).some(
          (i) => i.letterboxdRating === undefined
        )
      ) {
        await addLetterboxdRatings(cached.items, filmPageLimit, skip);
        await storeDetails(key, cached);
      }
      return cached;
    }
  }
  const job = buildDetails(config, listUrl, media, filmPageLimit, skip)
    .then(async (details) => {
      await storeDetails(key, details);
      return details;
    })
    .finally(() => detailsJobs.delete(key));
  detailsJobs.set(key, job);
  return job;
}

/** Titles of the list (default: the row's current one) not in the library */
export async function getMissingForRow(
  configId: string,
  url?: string,
  fresh = false
): Promise<ListMissingResult> {
  const config = findRow(configId);
  const listUrl =
    url || (config as { lastRandomUrl?: string }).lastRandomUrl || '';
  if (!listUrl) throw new Error('The row shows no list yet');
  const media = rowMedia(config);

  const arr = await arrIds(config, media).catch((error) => {
    logger.warn('Could not read Radarr/Sonarr', {
      label: 'Program Missing',
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  });
  const [details, library] = await Promise.all([
    listDetails(
      config,
      listUrl,
      media,
      fresh,
      MAX_FILM_PAGES,
      media === 'movie' && arr ? arr : undefined
    ),
    getLibraryTmdbIds(media),
  ]);
  // Library and Radarr/Sonarr change more often than the list: check now
  const items = details.items
    .filter((i) => !library.has(i.tmdbId))
    .map((i) => ({
      ...i,
      inArr: !arr
        ? false
        : media === 'movie'
        ? arr.has(i.tmdbId)
        : !!i.tvdbId && arr.has(i.tvdbId),
    }));

  return {
    url: listUrl,
    arr: media === 'movie' ? 'radarr' : 'sonarr',
    arrMissing: arr === null,
    via:
      getSettings().overseerr?.hostname && getSettings().overseerr?.apiKey
        ? 'seerr'
        : media === 'movie'
        ? 'radarr'
        : 'sonarr',
    total: details.total,
    inLibrary: details.total - items.length,
    items,
  };
}

// --- Read ahead after a row draws a list -----------------------------------

const prefetchQueue: { configId: string; url: string }[] = [];
let prefetching = false;
/** Wait after the sync so the read-ahead doesn't slow it down */
const PREFETCH_DELAY_MS = 2 * 60 * 1000;

/** Read a row's new list in the background so the dialog opens at once */
export function prefetchMissing(configId: string, url: string): void {
  if (!url || prefetchQueue.some((q) => q.url === url)) return;
  prefetchQueue.push({ configId, url });
  if (prefetching) return;
  prefetching = true;
  setTimeout(async () => {
    try {
      while (prefetchQueue.length > 0) {
        const next = prefetchQueue.shift() as { configId: string; url: string };
        try {
          const config = findRow(next.configId);
          const started = Date.now();
          const details = await listDetails(
            config,
            next.url,
            rowMedia(config),
            false,
            // Film pages cost a solver browser each: only when the dialog opens
            0
          );
          logger.debug('Read ahead missing titles', {
            label: 'Program Missing',
            url: next.url,
            missing: details.items.length,
            ms: Date.now() - started,
          });
        } catch (error) {
          logger.debug('Read ahead failed', {
            label: 'Program Missing',
            url: next.url,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } finally {
      prefetching = false;
    }
  }, PREFETCH_DELAY_MS).unref?.();
}

/**
 * The quality profile and root folder the row would add with must exist in
 * Radarr/Sonarr (settings can point at ones deleted there since)
 */
async function checkArrSetup(
  config: CollectionConfig,
  media: 'movie' | 'tv'
): Promise<void> {
  const settings = getSettings();
  const { getRadarrAPI, getSonarrAPI } = await import(
    '@server/lib/collections/services/ArrTagUtils'
  );
  const name = media === 'movie' ? 'Radarr' : 'Sonarr';
  const serverId =
    media === 'movie'
      ? config.directDownloadRadarrServerId
      : config.directDownloadSonarrServerId;
  const servers: (RadarrSettings | SonarrSettings)[] =
    media === 'movie' ? settings.radarr : settings.sonarr;
  const server =
    (serverId !== undefined && serverId !== null
      ? servers.find((s) => s.id === serverId)
      : undefined) ?? servers.find((s) => s.isDefault);
  if (!server) throw new Error(`No default ${name} server is set up`);
  const profileId =
    (media === 'movie'
      ? config.directDownloadRadarrProfileId
      : config.directDownloadSonarrProfileId) || server.activeProfileId;
  const rootFolder =
    (media === 'movie'
      ? config.directDownloadRadarrRootFolder
      : config.directDownloadSonarrRootFolder) ?? server.activeDirectory;
  const api =
    media === 'movie' ? getRadarrAPI(server.id) : getSonarrAPI(server.id);
  const [profiles, folders] = await Promise.all([
    api.getProfiles(),
    api.getRootFolders(),
  ]);
  const problems: string[] = [];
  if (!profiles.some((p) => p.id === Number(profileId))) {
    problems.push(`quality profile ${profileId} no longer exists`);
  }
  if (!folders.some((f) => f.path === rootFolder)) {
    problems.push(`root folder ${rootFolder} does not exist`);
  }
  if (problems.length > 0) {
    throw new Error(
      `${name}: ${problems.join(', ')}. Pick them again in Settings → ${name}.`
    );
  }
}

interface AddResult {
  added: number;
  already: number;
  failed: string[];
  /** Where the titles went */
  via: 'seerr' | 'radarr' | 'sonarr';
}

/**
 * Request the titles in Seerr as its admin (the owner): approved at once,
 * Seerr picks the Radarr/Sonarr server, profile and folder
 */
async function requestViaSeerr(
  config: CollectionConfig,
  media: 'movie' | 'tv',
  picked: ListMissingItem[]
): Promise<AddResult> {
  const { default: OverseerrAPI } = await import('@server/api/overseerr');
  const api = new OverseerrAPI(getSettings().overseerr);
  const admin = await api.getAdminUser();
  const userId = admin?.id ?? 1;
  let added = 0;
  let already = 0;
  const failed: string[] = [];
  for (const item of picked) {
    if (item.inArr) {
      already++;
      continue;
    }
    try {
      await api.createRequest({
        mediaId: item.tmdbId,
        mediaType: media,
        tvdbId: item.tvdbId,
        seasons: media === 'tv' ? 'all' : undefined,
        userId,
      });
      item.inArr = true;
      added++;
      logger.info(`Requested ${item.title} in Seerr from the Program page`, {
        label: 'Program Missing',
        collection: config.name,
        tmdbId: item.tmdbId,
      });
    } catch (error) {
      const e = error as {
        message?: string;
        response?: { status?: number; data?: { message?: string } };
      };
      const message = e.response?.data?.message ?? e.message ?? String(error);
      // 409: already requested or available
      if (e.response?.status === 409 || /already/i.test(message)) {
        item.inArr = true;
        already++;
      } else {
        failed.push(item.title);
        logger.warn(`Could not request ${item.title} in Seerr`, {
          label: 'Program Missing',
          collection: config.name,
          status: e.response?.status,
          error: message,
        });
      }
    }
  }
  return { added, already, failed, via: 'seerr' };
}

/** Add the picked titles of a row's list to Radarr/Sonarr */
export async function addMissingForRow(
  configId: string,
  url: string,
  tmdbIds: number[]
): Promise<AddResult> {
  const config = findRow(configId);
  const media = rowMedia(config);
  const known = await getMissingForRow(configId, url);
  const wanted = new Set(tmdbIds);
  const picked = known.items.filter((i) => wanted.has(i.tmdbId));
  const seerr = getSettings().overseerr;
  if (seerr?.hostname && seerr?.apiKey) {
    return requestViaSeerr(config, media, picked);
  }
  if (picked.some((i) => !i.inArr)) await checkArrSetup(config, media);
  const { directDownloadService } = await import(
    '@server/lib/collections/services/DirectDownloadService'
  );
  const source = config.type === 'mdblist' ? 'mdblist' : 'letterboxd';
  let added = 0;
  let already = 0;
  const failed: string[] = [];
  for (const item of picked) {
    if (item.inArr) {
      already++;
      continue;
    }
    const missingItem: MissingItem = {
      tmdbId: item.tmdbId,
      tvdbId: item.tvdbId,
      mediaType: media,
      title: item.title,
      year: item.year,
      originalPosition: item.position,
      source,
    };
    try {
      if (media === 'movie') {
        await directDownloadService.addMovieToRadarr(
          missingItem,
          config,
          source
        );
      } else {
        await directDownloadService.addSeriesToSonarr(
          missingItem,
          config,
          0,
          source
        );
      }
      item.inArr = true;
      added++;
      logger.info(`Added ${item.title} to ${known.arr} from the Program page`, {
        label: 'Program Missing',
        collection: config.name,
        tmdbId: item.tmdbId,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Radarr/Sonarr answer 400 when the title is already there
      if (/already|exists/i.test(message)) {
        item.inArr = true;
        already++;
      } else {
        failed.push(item.title);
        logger.warn(`Could not add ${item.title} to ${known.arr}`, {
          label: 'Program Missing',
          collection: config.name,
          error: message,
        });
      }
    }
  }
  return { added, already, failed, via: known.arr };
}

import PlexAPI from '@server/api/plexapi';
import TheMovieDb from '@server/api/themoviedb';
import { getRepository } from '@server/datasource';
import { User } from '@server/entity/User';
import type { MissingItem } from '@server/lib/collections/core/types';
import type { CollectionConfig } from '@server/lib/settings';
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

const CACHE_MS = 30 * 60 * 1000;
const RATING_TTL = 30 * 24 * 60 * 60 * 1000;
/** Film pages fetched per request for Letterboxd ratings (cached after) */
const MAX_FILM_PAGES = 120;

const resultCache = new Map<
  string,
  { at: number; result: ListMissingResult }
>();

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

type RatingCache = Record<string, { r: number | null; at: number }>;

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

async function addLetterboxdRatings(items: ListMissingItem[]): Promise<void> {
  const file = await ratingCacheFile();
  const cache = readRatingCache(file);
  const now = Date.now();
  const todo: ListMissingItem[] = [];
  for (const item of items) {
    if (!item.letterboxdUrl) continue;
    const hit = cache[item.letterboxdUrl];
    if (hit && now - hit.at < RATING_TTL) item.letterboxdRating = hit.r;
    else todo.push(item);
  }
  let changed = false;
  await inParallel(todo.slice(0, MAX_FILM_PAGES), 3, async (item) => {
    try {
      const html = await fetchFilmPage(item.letterboxdUrl as string);
      item.letterboxdRating = parseLetterboxdRating(html);
      cache[item.letterboxdUrl as string] = {
        r: item.letterboxdRating,
        at: Date.now(),
      };
      changed = true;
    } catch (error) {
      logger.debug(`Letterboxd rating failed for ${item.letterboxdUrl}`, {
        label: 'Program Missing',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
  if (changed && file) {
    try {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cache));
      fs.renameSync(tmp, file);
    } catch {
      // Only a cache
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
  const key = `${configId}|${listUrl}`;
  const cached = resultCache.get(key);
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) {
    return cached.result;
  }

  const media = rowMedia(config);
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

  const [, , arr] = await Promise.all([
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
    media === 'movie' ? addLetterboxdRatings(items) : Promise.resolve(),
    arrIds(config, media).catch((error) => {
      logger.warn('Could not read Radarr/Sonarr', {
        label: 'Program Missing',
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }),
  ]);
  if (arr) {
    for (const item of items) {
      item.inArr =
        media === 'movie'
          ? arr.has(item.tmdbId)
          : !!item.tvdbId && arr.has(item.tvdbId);
    }
  }

  const result: ListMissingResult = {
    url: listUrl,
    arr: media === 'movie' ? 'radarr' : 'sonarr',
    arrMissing: arr === null,
    total: raw.length,
    inLibrary: raw.length - missing.length,
    items,
  };
  resultCache.set(key, { at: Date.now(), result });
  return result;
}

/** Add the picked titles of a row's list to Radarr/Sonarr */
export async function addMissingForRow(
  configId: string,
  url: string,
  tmdbIds: number[]
): Promise<{ added: number; already: number; failed: string[] }> {
  const config = findRow(configId);
  const media = rowMedia(config);
  const known = await getMissingForRow(configId, url);
  const wanted = new Set(tmdbIds);
  const picked = known.items.filter((i) => wanted.has(i.tmdbId));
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
  return { added, already, failed };
}

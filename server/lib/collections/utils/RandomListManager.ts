import type { TraktListResponse } from '@server/api/trakt';
import type { LibraryItemsCache } from '@server/lib/collections/core/CollectionUtilities';
import {
  listInSeason,
  setSeasonMode,
} from '@server/lib/collections/program/schedule';
import {
  isAllowedListTitle,
  isChartListTitle,
  themeAllowsCountry,
  themeAllowsRanking,
} from '@server/lib/collections/utils/listLanguage';
import type { CollectionConfig } from '@server/lib/settings';
import logger from '@server/logger';
import {
  buildTraktRedirectUri,
  persistTraktTokens,
} from '@server/utils/traktAuth';
import fs from 'fs';
import path from 'path';

/** Lower-case names of the other rows in the same library as `me` */
export function takenRowNames(
  configs: readonly CollectionConfig[],
  me: CollectionConfig
): Set<string> {
  const libs = (v: unknown) => (Array.isArray(v) ? v : [v]).map(String);
  const mine = new Set(libs(me.libraryId));
  return new Set(
    configs
      .filter(
        (c) =>
          c.id !== me.id &&
          c.name &&
          c.name !== 'DYNAMIC_RANDOM_TITLE' &&
          libs(c.libraryId).some((l) => mine.has(l))
      )
      .map((c) => c.name.trim().toLowerCase())
  );
}

/** The rotation's other themes, in random order */
export function otherThemes(themes: readonly string[], current?: string) {
  const cur = current?.trim().toLowerCase();
  const rest = themes.filter((t) => t.trim().toLowerCase() !== cur);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return rest;
}

export function normalizeListUrl(url: string): string {
  const bare = url
    .trim()
    .toLowerCase()
    .replace(/[?#].*$/, '')
    .replace(/^https?:\/\//, '')
    .replace(/^(www|app|m)\./, '')
    .replace(/\/+$/, '');
  const canonical =
    bare.match(/^themoviedb\.org\/collection\/\d+/) ??
    bare
      .replace(/^imdb\.com\/[a-z]{2}(-[a-z]{2})?\//, 'imdb.com/')
      .match(/^imdb\.com\/list\/ls\d+/) ??
    bare.match(/^letterboxd\.com\/[^/]+\/list\/[^/]+/) ??
    bare.match(/^trakt\.tv\/users\/[^/]+\/lists\/[^/]+/) ??
    bare.match(/^mdblist\.com\/lists\/[^/]+\/[^/]+/);
  return canonical ? canonical[0] : bare;
}

export type RandomListSource =
  | 'trakt'
  | 'tmdb'
  | 'imdb'
  | 'letterboxd'
  | 'mdblist';

interface MdblistPoolEntry {
  url: string;
  name: string;
  mediatype: 'movie' | 'show';
  items: number;
  likes: number;
}

/** A list the user re-tagged or blocked, for every row */
export interface ListLibraryEntry {
  url: string;
  title?: string;
  tags?: string[];
  mediatype?: 'movie' | 'show';
  blocked?: boolean;
  /** When the list may be drawn: a season, "any" or "01-09..30-11" */
  when?: string;
}

interface MdblistPool {
  lists: MdblistPoolEntry[];
  queries: Record<string, number>; // search query -> last run (ms)
  lastGrownAt: number;
}

interface RandomListHistoryEntry {
  url: string;
  usedAt: string; // ISO timestamp
  title?: string; // list title when it was drawn
}

interface LetterboxdPool {
  urls: string[];
  pages: Record<string, number>; // page number -> last scraped (ms)
  lastGrownAt: number;
  // Lists on the popular root when the pool was first built. Before the pool
  // existed these were the only random lists, so they have been shown many
  // times already: treat them as used, from `since`, for the cooldown.
  legacy?: { urls: string[]; since: number };
}

/**
 * RandomListManager - Manages random list configuration files with built-in defaults
 *
 * Handles reading and parsing of config files for random list rotation:
 * - /config/random-lists/trakt.txt
 * - /config/random-lists/tmdb.txt
 * - /config/random-lists/imdb.txt
 * - /config/random-lists/letterboxd.txt
 *
 * Also provides built-in default lists when user configuration is not available.
 */

/** A TMDB list ("themoviedb.org/list/8701744-name"); its id */
export const TMDB_LIST = /themoviedb\.org\/list\/(\d+)/i;

/**
 * Can this own list play in a row of this source? MDBList rows also take
 * TMDB lists (movies and shows), Letterboxd rows only Letterboxd lists.
 */
export function ownListFits(url: string, sourceType: string): boolean {
  if (sourceType === 'mdblist') {
    return url.includes('mdblist.com') || TMDB_LIST.test(url);
  }
  return url.includes('letterboxd.com');
}

interface ValidatedEntry {
  ok: boolean; // enough library titles
  at: number; // ms
  title?: string; // page title, for the title filters of later draws
  hits?: number; // library films found on the first page (counted up to the need)
}

interface RowItemsEntry {
  url?: string;
  keys: string[]; // Plex rating keys the row shows
  at: number; // ms
}

export class RandomListManager {
  private static configDir: string;
  private static cache: Map<
    string,
    { enabled: boolean; urls: string[]; excludes: string[]; lastRead: number }
  > = new Map();
  private static readonly CACHE_TTL = 60000; // 1 minute cache

  // Discovery cache for dynamically discovered lists
  private static discoveryCache: Map<
    string,
    {
      urls: string[];
      lastDiscovered: number;
      nextRefresh: number;
      failureCount?: number;
    }
  > = new Map();
  private static readonly DISCOVERY_CACHE_TTL = 30 * 24 * 60 * 60 * 1000; // 30 days
  private static readonly NEGATIVE_CACHE_TTL = 4 * 60 * 60 * 1000; // 4 hours for failed discovery

  // URLs already claimed by another config in the current sync run
  private static syncRunSelectedUrls = new Set<string>();

  public static beginSyncRun(): void {
    this.syncRunSelectedUrls.clear();
  }

  public static endSyncRun(): void {
    this.syncRunSelectedUrls.clear();
  }

  // Built-in fallback lists — stable editorial lists, used when discovery fails
  private static readonly FALLBACK_LISTS: Record<string, string[]> = {
    imdb: [
      'https://www.imdb.com/list/ls004285815/', // IMDb Top 250 Movies
      'https://www.imdb.com/list/ls058982944/', // Oscar Winning Movies
      'https://www.imdb.com/list/ls055592025/', // AFI's 100 Years...100 Movies
      'https://www.imdb.com/list/ls091520106/', // Sci-Fi Movies
      'https://www.imdb.com/list/ls056092300/', // Best Horror Movies
      'https://www.imdb.com/list/ls009668711/', // Best 80s Movies
      'https://www.imdb.com/list/ls068082370/', // Must See Crime Movies
    ],
    letterboxd: [
      'https://letterboxd.com/official/list/top-250-films-with-the-most-fans/',
      'https://letterboxd.com/official/list/the-letterboxd-top-250-as-of-2025/',
      'https://letterboxd.com/imthelizardking/list/rotten-tomatoes-300-best-movies-of-all-time/',
      'https://letterboxd.com/jbutts15/list/the-complete-criterion-collection/',
      'https://letterboxd.com/dave/list/imdb-top-250/',
    ],
    tmdb: [
      'https://www.themoviedb.org/collection/645', // James Bond (27)
      'https://www.themoviedb.org/collection/9485', // Fast & Furious (12)
      'https://www.themoviedb.org/collection/10', // Star Wars (9)
      'https://www.themoviedb.org/collection/1241', // Harry Potter (8)
      'https://www.themoviedb.org/collection/87359', // Mission: Impossible (8)
      'https://www.themoviedb.org/collection/328', // Jurassic Park (7)
      'https://www.themoviedb.org/collection/86311', // Avengers (6)
      'https://www.themoviedb.org/collection/8945', // Mad Max (6)
      'https://www.themoviedb.org/collection/399', // Predator (6)
      'https://www.themoviedb.org/collection/84', // Indiana Jones (5)
      'https://www.themoviedb.org/collection/1570', // Die Hard (5)
      'https://www.themoviedb.org/collection/295', // Pirates of the Caribbean (5)
      'https://www.themoviedb.org/collection/31562', // Bourne (5)
      'https://www.themoviedb.org/collection/404609', // John Wick (4)
      'https://www.themoviedb.org/collection/2344', // The Matrix (4)
      'https://www.themoviedb.org/collection/8091', // Alien (4)
    ],
  };

  // TMDB filtered collections cache (from daily export)
  private static tmdbFilteredCache: {
    collections: { id: number; name: string }[];
    lastFiltered: number;
    nextRefresh: number;
  } | null = null;
  private static readonly TMDB_FILTERED_CACHE_TTL = 30 * 24 * 60 * 60 * 1000; // 30 days

  // TMDB collections discovered from user's library (much smaller, pre-validated)
  private static tmdbLibraryCollectionsCache: {
    urls: string[];
    lastBuilt: number;
    nextRefresh: number;
  } | null = null;
  private static tmdbLibraryBuildPromise: Promise<string[]> | null = null;
  private static readonly TMDB_LIBRARY_CACHE_TTL = 7 * 24 * 60 * 60 * 1000; // 7 days
  private static readonly TMDB_LIBRARY_NEGATIVE_TTL = 4 * 60 * 60 * 1000; // 4 hours

  /**
   * Initialize the RandomListManager with the config directory
   */
  private static jsonCache = new Map<
    string,
    { mtimeMs: number; size: number; data: unknown }
  >();

  /**
   * Parse a pool or cache file once per change: the Program page reads the
   * same files for every tag and row. Writes replace the file (rename), so
   * a new mtime or size means new data.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private static readJsonFile(file: string): any {
    const stat = fs.statSync(file);
    const hit = this.jsonCache.get(file);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
      return hit.data;
    }
    const data = JSON.parse(fs.readFileSync(file, 'utf-8'));
    this.jsonCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, data });
    return data;
  }

  /** A file in the random-lists folder (null before initialize) */
  public static dataFile(name: string): string | null {
    return this.configDir ? path.join(this.configDir, name) : null;
  }

  public static initialize(configDirectory: string): void {
    this.configDir = path.join(configDirectory, 'random-lists');

    // Ensure the random-lists directory exists
    if (!fs.existsSync(this.configDir)) {
      fs.mkdirSync(this.configDir, { recursive: true });
      logger.info('Created random-lists config directory', {
        label: 'RandomListManager',
        path: this.configDir,
      });
    }

    // Create template files if they don't exist
    this.createTemplateFiles();
  }

  /**
   * Create template configuration files for all source types
   */
  private static createTemplateFiles(): void {
    const templates = {
      trakt: `# Trakt Random Lists Configuration
#
# Add one Trakt list URL per line below to override the default true random search
# Set enabled=true and add custom URLs below to use your own lists instead
# Add exclude=URL lines to keep specific lists out of the random rotation

enabled=false

# Example URLs (set enabled=true to activate):

https://trakt.tv/users/justin/lists/imdb-top-250
https://trakt.tv/users/giladg/lists/netflix-originals
https://trakt.tv/users/sp1ti/lists/best-of-2023
https://trakt.tv/users/hdlists/lists/popular-tv-shows
https://trakt.tv/users/movistapp/lists/oscar-winners
`,
      tmdb: `# TMDB Random Collections Configuration
#
# Add one TMDB collection URL per line below to override the default true random search
# Set enabled=true and add custom URLs below to use your own collections instead
# Add exclude=URL lines to keep specific lists out of the random rotation

enabled=false

# Example URLs (set enabled=true to activate):

https://www.themoviedb.org/collection/1570
https://www.themoviedb.org/collection/448150
https://www.themoviedb.org/collection/9485
https://www.themoviedb.org/collection/86311
https://www.themoviedb.org/collection/131295
`,
      imdb: `# IMDb Random Lists Configuration
#
# Add one IMDb list URL per line below to override the default true random search
# Set enabled=true and add custom URLs below to use your own lists instead
# Add exclude=URL lines to keep specific lists out of the random rotation

enabled=false

# Example URLs (set enabled=true to activate):

https://www.imdb.com/list/ls004285815/
https://www.imdb.com/list/ls058982944/
https://www.imdb.com/list/ls055592025/
https://www.imdb.com/list/ls091520106/
https://www.imdb.com/list/ls056092300/
`,
      letterboxd: `# Letterboxd Random Lists Configuration
#
# Add one Letterboxd list URL per line below to override the default true random search
# Set enabled=true and add custom URLs below to use your own lists instead
# Add exclude=URL lines to keep specific lists out of the random rotation

enabled=false

# Example URLs (set enabled=true to activate):

https://letterboxd.com/official/list/top-250-films-with-the-most-fans/
https://letterboxd.com/official/list/the-letterboxd-top-250-as-of-2025/
https://letterboxd.com/imthelizardking/list/rotten-tomatoes-300-best-movies-of-all-time/
https://letterboxd.com/jbutts15/list/the-complete-criterion-collection/
https://letterboxd.com/dave/list/imdb-top-250/
`,
      mdblist: `# MDBList Random Lists Configuration
#
# Add one MDBList list URL per line below to override the default random pool
# (popular MDBList lists, grown over time, for movies and shows)
# Set enabled=true and add custom URLs below to use your own lists instead
# Add exclude=URL lines to keep specific lists out of the random rotation

enabled=false

# Example URLs (set enabled=true to activate):

https://mdblist.com/lists/linaspurinis/top-watched-movies-of-the-week
https://mdblist.com/lists/garycrawfordgc/latest-tv-shows
`,
    };

    for (const [sourceType, template] of Object.entries(templates)) {
      const filePath = path.join(this.configDir, `${sourceType}.txt`);

      // Only create the file if it doesn't exist (don't overwrite user customizations)
      if (!fs.existsSync(filePath)) {
        try {
          fs.writeFileSync(filePath, template, 'utf-8');
          logger.debug(`Created template file: ${sourceType}.txt`, {
            label: 'RandomListManager',
            filePath,
          });
        } catch (error) {
          logger.warn(`Failed to create template file: ${sourceType}.txt`, {
            label: 'RandomListManager',
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  /**
   * Check if random lists are enabled for a given source type
   */
  public static isEnabled(sourceType: RandomListSource): boolean {
    const config = this.readConfig(sourceType);
    return config.enabled;
  }

  /**
   * Get random list URLs for a given source type
   * Priority: User config > Dynamically discovered lists
   */
  public static async getRandomUrls(
    sourceType: RandomListSource,
    targetMediaType?: 'movie' | 'tv',
    theme?: string
  ): Promise<string[]> {
    const config = this.readConfig(sourceType);
    const filter = (urls: string[]) =>
      this.applyExclusions(sourceType, urls, config.excludes);

    // Priority 1: If user has configured URLs and enabled random lists, use those
    const userUrls = config.enabled ? filter(config.urls) : [];
    if (userUrls.length > 0) {
      logger.debug(`Using user-configured random lists for ${sourceType}`, {
        label: 'RandomListManager',
        sourceType,
        count: userUrls.length,
      });
      return userUrls;
    }

    // Priority 2: lists matching the collection's active theme
    if (theme?.trim()) {
      const themed = filter(
        await this.getThemedUrls(sourceType, theme, targetMediaType)
      );
      if (themed.length > 0) {
        logger.info(
          `Using ${themed.length} ${sourceType} lists for theme "${theme}"`,
          { label: 'RandomListManager', sourceType, theme }
        );
        return themed;
      }
      logger.warn(
        `No ${sourceType} lists found for theme "${theme}", using the general pool`,
        { label: 'RandomListManager', sourceType, theme }
      );
    }

    // Priority 3: Dynamically discover lists
    const discoveredUrls = filter(
      await this.getDiscoveredUrls(sourceType, targetMediaType)
    );
    if (discoveredUrls.length > 0) {
      logger.info(
        `Using ${discoveredUrls.length} discovered random lists for ${sourceType}`,
        {
          label: 'RandomListManager',
          sourceType,
          count: discoveredUrls.length,
        }
      );
      return discoveredUrls;
    }

    // Priority 3: Built-in fallback lists (movie-only — TV has no curated fallbacks)
    if (targetMediaType !== 'tv') {
      const fallbackUrls = filter(this.FALLBACK_LISTS[sourceType] ?? []);
      if (fallbackUrls.length > 0) {
        logger.warn(
          `Discovery failed for ${sourceType}, using ${fallbackUrls.length} built-in fallback lists`,
          {
            label: 'RandomListManager',
            sourceType,
            count: fallbackUrls.length,
          }
        );
        return fallbackUrls;
      }
    }

    logger.warn(`No random lists available for ${sourceType}`, {
      label: 'RandomListManager',
      sourceType,
    });
    return [];
  }

  private static applyExclusions(
    sourceType: RandomListSource,
    pool: string[],
    excludes: string[] = this.readConfig(sourceType).excludes
  ): string[] {
    if (excludes.length === 0) return pool;

    const excluded = new Set(excludes.map(normalizeListUrl));
    const kept = pool.filter((url) => !excluded.has(normalizeListUrl(url)));
    if (kept.length < pool.length) {
      logger.debug(`Excluded ${pool.length - kept.length} random lists`, {
        label: 'RandomListManager',
        sourceType,
        poolSize: pool.length,
      });
    }
    return kept;
  }

  /**
   * Get a random URL with title for a given source type with optional media type validation
   */
  /** Share of draws (%) that prefer the user's own and kept lists */
  /** Cap of draws that prefer marked lists, so new lists keep coming */
  public static readonly MARKED_SHARE_CAP = 70;

  /** % of draws that prefer the row's marked lists: 2 ≈ 1 in 5, 10 ≈ 1 in 2 */
  public static markedShare(marked: number): number {
    if (marked <= 0) return 0;
    return Math.min(this.MARKED_SHARE_CAP, (100 * marked) / (marked + 8));
  }
  /** Days before the user's own and kept lists may come back */
  private static readonly FAVORITE_COOLDOWN_DAYS = 30;

  /** Out-of-season lists skipped per draw without using up a draw */
  private static readonly MAX_SEASON_SKIPS = 10;

  /** The running draw is for a country theme (see themeAllowsCountry) */
  private static drawAllowsCountry = false;
  private static drawAllowsRanking = false;
  /** Custom and tagged lists of the current draw: no title filters */
  private static drawFavorites = new Set<string>();
  /** Library films a found list needs for the row of the current draw */
  private static drawMinMatches = 4;

  /**
   * Letterboxd pages fetched to check lists in the running draw. Each one
   * costs ~25s through a solver, so a draw stops fetching after
   * MAX_DRAW_PAGE_CHECKS and takes the best list it saw.
   */
  private static readonly MAX_DRAW_PAGE_CHECKS = 6;
  private static drawPageChecks = 0;
  private static drawBest: { url: string; hits: number } | null = null;

  /**
   * Checks in a row that failed because the source could not be reached
   * (DNS, timeout, solver down). After MAX_SOURCE_ERRORS the draw gives up
   * instead of trying hundreds of lists that fail the same way.
   */
  private static readonly MAX_SOURCE_ERRORS = 3;
  private static drawSourceErrors = 0;

  /** Lists taken with fewer films than the row wants (no redraw) */
  private static thinDraws = new Set<string>();

  /** The draw took this list with too few films, after its page budget */
  public static isThinDraw(configId: string, url: string | undefined) {
    return !!url && this.thinDraws.has(`${configId}|${normalizeListUrl(url)}`);
  }

  /** The error says the source was not reached, not that the list is bad */
  public static isUnreachableError(error: unknown): boolean {
    const code = (error as { code?: unknown })?.code;
    const message = error instanceof Error ? error.message : String(error);
    return (
      (typeof code === 'string' &&
        /^(EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ECONNABORTED|EHOSTUNREACH|ENETUNREACH)$/.test(
          code
        )) ||
      /EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|socket hang up|timeout|Could not reach|Cloudflare solver\(s\) failed|backing off/i.test(
        message
      )
    );
  }

  /** Count a failed check; true when the source looks unreachable */
  private static noteCheckError(error: unknown): void {
    if (this.isUnreachableError(error)) this.drawSourceErrors++;
  }

  /**
   * Library films a found random list needs before the row plays it
   * (minLibraryItems, default 10, at most maxItems). The check at draw time
   * and the count after the list is fetched use the same number, so a list
   * that passes the check is not thrown out after its pages were fetched.
   */
  public static minLibraryFilms(config?: {
    minLibraryItems?: unknown;
    maxItems?: number;
  }): number {
    const setting = config?.minLibraryItems;
    const min = typeof setting === 'number' && setting >= 0 ? setting : 10;
    const max =
      config?.maxItems && config.maxItems > 0 ? config.maxItems : Infinity;
    return Math.min(min, max);
  }

  /** What the check at draw time asks of a row (4 without a row limit) */
  private static drawNeedFor(config?: {
    minLibraryItems?: unknown;
    maxItems?: number;
  }): number {
    // Rows without maxItems skip the count after fetching
    return config?.maxItems && config.maxItems > 0
      ? this.minLibraryFilms(config)
      : 4;
  }

  /** The row's need, read from its config (4 when the row is unknown) */
  private static async rowMinMatches(configId?: string): Promise<number> {
    if (!configId) return 4;
    const { getSettings } = await import('@server/lib/settings');
    const entry = this.resolveConfigEntry(
      getSettings().plex.collectionConfigs ?? [],
      configId
    );
    return this.drawNeedFor(
      entry?.config as { minLibraryItems?: unknown; maxItems?: number }
    );
  }

  /**
   * A stored list check, read for a need of `need` library films:
   * true = enough, false = too few, undefined = check again
   */
  private static checkedEnough(
    entry: ValidatedEntry | undefined,
    need: number
  ): boolean | undefined {
    if (!entry || Date.now() - entry.at >= this.VALIDATED_TTL) return undefined;
    if (typeof entry.hits === 'number') {
      if (entry.hits >= need) return true;
      // An ok check stopped counting at its own need: count again
      return entry.ok ? undefined : false;
    }
    // Checks from before hits were stored needed 4 films
    if (!entry.ok) return need >= 4 ? false : undefined;
    return need <= 4 ? true : undefined;
  }

  /** Rows whose next sync should draw even while they are off today */
  private static drawRequests = new Map<string, number>();

  /** Lists picked by hand ("Show now"), by row and list, with pick time */
  private static pickedDraws = new Map<string, number>();

  /**
   * The row plays this list because the user picked it: it stays, however
   * few library films it has or however much it shares with another row
   */
  public static isPickedDraw(configId: string, url: string | undefined) {
    if (!url) return false;
    const at = this.pickedDraws.get(`${configId}|${normalizeListUrl(url)}`);
    return at !== undefined && Date.now() - at < 60 * 60 * 1000;
  }

  /**
   * A list the user picked to show now (Program: "Show now"): used once by
   * the next draw, which counts it in the row's history like any draw
   */
  private static async takePickedList(
    sourceType: RandomListSource,
    configId?: string
  ): Promise<{ url: string; title: string } | null> {
    if (!configId) return null;
    try {
      const { getSettings } = await import('@server/lib/settings');
      const settings = getSettings();
      const configs = settings.plex.collectionConfigs || [];
      const entry = this.resolveConfigEntry(configs, configId);
      const picked = entry?.config as
        | { nextRandomUrl?: string; nextRandomTitle?: string }
        | undefined;
      const url = picked?.nextRandomUrl;
      if (!entry || !url) return null;
      const rest = { ...configs[entry.index] } as Record<string, unknown>;
      delete rest.nextRandomUrl;
      delete rest.nextRandomTitle;
      // Other syncs (a full sync right after) keep it, see heldPick
      rest.lastRandomPickedAt = new Date().toISOString();
      configs[entry.index] = rest as unknown as (typeof configs)[number];
      settings.plex.collectionConfigs = configs;
      settings.save();
      const own = (
        rest.ownLists as { url: string; title?: string }[] | undefined
      )?.find((l) => normalizeListUrl(l.url) === normalizeListUrl(url));
      const title =
        own?.title?.trim() ||
        picked?.nextRandomTitle?.trim() ||
        (await this.listTitle(url).catch(() => null)) ||
        (await this.extractTitleFromUrl(url, sourceType));
      this.syncRunSelectedUrls.add(url);
      // The sync that brought the pick asked for a draw: that was this one
      for (const id of Array.from(this.drawRequests.keys())) {
        if (configId === id || configId.startsWith(`${id}-`)) {
          this.drawRequests.delete(id);
        }
      }
      this.pickedDraws.set(`${configId}|${normalizeListUrl(url)}`, Date.now());
      await this.persistLastRandomUrl(configId, url);
      await this.persistLastRandomTitle(configId, title, url);
      logger.info(`Showing the list picked by hand: ${title}`, {
        label: 'RandomListManager',
        configId,
        url,
      });
      return { url, title };
    } catch (error) {
      logger.warn('Failed to use the picked list', {
        label: 'RandomListManager',
        configId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Rows that play their custom lists in order take the list after the one
   * shown last (the first one after the last, or when none was shown)
   */
  private static async nextInOrder(
    sourceType: RandomListSource,
    configId?: string
  ): Promise<{ url: string; title: string } | null> {
    if (!configId) return null;
    const { getSettings } = await import('@server/lib/settings');
    const entry = this.resolveConfigEntry(
      getSettings().plex.collectionConfigs || [],
      configId
    );
    const c = entry?.config as
      | {
          ownLists?: { url: string; title?: string }[];
          ownListsInOrder?: boolean;
          lastRandomUrl?: string;
        }
      | undefined;
    if (!c?.ownListsInOrder) return null;
    const blocked = new Set(this.blockedListKeys());
    const lists = (c.ownLists ?? []).filter(
      (l) =>
        ownListFits(l.url, sourceType) && !blocked.has(normalizeListUrl(l.url))
    );
    if (lists.length === 0) return null;
    const last = c.lastRandomUrl ? normalizeListUrl(c.lastRandomUrl) : '';
    const at = lists.findIndex((l) => normalizeListUrl(l.url) === last);
    const list = lists[(at + 1) % lists.length];
    const title =
      list.title?.trim() ||
      (await this.listTitle(list.url).catch(() => null)) ||
      (await this.extractTitleFromUrl(list.url, sourceType));
    this.syncRunSelectedUrls.add(list.url);
    await this.persistLastRandomUrl(configId, list.url);
    await this.persistLastRandomTitle(configId, title, list.url);
    logger.info(`Showing the next custom list in order: ${title}`, {
      label: 'RandomListManager',
      configId,
      url: list.url,
    });
    return { url: list.url, title };
  }

  /** A manual sync ("draw now") draws a new list even on a day off */
  public static requestDraw(configId: string): void {
    this.drawRequests.set(configId, Date.now());
  }

  /** How long a list picked by hand stays against other draws */
  private static readonly PICK_HOLD_MS = 24 * 60 * 60 * 1000;

  /**
   * A list picked by hand stays for a day: a full sync or the row's next
   * scheduled sync keeps it. Only "draw now" on the row draws again.
   */
  private static async heldPick(
    configId?: string
  ): Promise<{ url: string; title: string } | null> {
    if (!configId || this.drawRequested(configId)) return null;
    try {
      const { getSettings } = await import('@server/lib/settings');
      const configs = getSettings().plex.collectionConfigs || [];
      const cfg = this.resolveConfigEntry(configs, configId)?.config as
        | {
            lastRandomUrl?: string;
            lastRandomTitle?: string;
            lastRandomPickedAt?: string;
          }
        | undefined;
      const at = Date.parse(cfg?.lastRandomPickedAt ?? '');
      if (!cfg?.lastRandomUrl || !(Date.now() - at < this.PICK_HOLD_MS)) {
        return null;
      }
      logger.info('Keeping the list picked by hand', {
        label: 'RandomListManager',
        configId,
        url: cfg.lastRandomUrl,
      });
      this.syncRunSelectedUrls.add(cfg.lastRandomUrl);
      this.pickedDraws.set(
        `${configId}|${normalizeListUrl(cfg.lastRandomUrl)}`,
        Date.now()
      );
      return {
        url: cfg.lastRandomUrl,
        title: cfg.lastRandomTitle || cfg.lastRandomUrl,
      };
    } catch {
      return null;
    }
  }

  /** A manual sync of the row asked for a new list (within 30 minutes) */
  private static drawRequested(configId: string): boolean {
    return Array.from(this.drawRequests.entries()).some(
      ([id, at]) =>
        Date.now() - at < 30 * 60 * 1000 &&
        (configId === id || configId.startsWith(`${id}-`))
    );
  }

  /**
   * A row that is off today keeps its current list instead of drawing:
   * nobody sees it, and the draw would use up a list for nothing.
   */
  private static async keptDraw(
    configId?: string
  ): Promise<{ url: string; title: string } | null> {
    if (!configId) return null;
    // Valid for every library of the row during this manual sync
    const requested = Array.from(this.drawRequests.entries()).some(
      ([id, at]) =>
        Date.now() - at < 30 * 60 * 1000 &&
        (configId === id || configId.startsWith(`${id}-`))
    );
    if (requested) return null;
    try {
      const { getSettings } = await import('@server/lib/settings');
      const configs = getSettings().plex.collectionConfigs || [];
      const entry = this.resolveConfigEntry(configs, configId);
      const cfg = entry?.config as
        | {
            isActive?: boolean;
            lastRandomUrl?: string;
            lastRandomTitle?: string;
          }
        | undefined;
      if (!cfg || cfg.isActive !== false || !cfg.lastRandomUrl) return null;
      logger.info('Row is off today, keeping its current list', {
        label: 'RandomListManager',
        configId,
        url: cfg.lastRandomUrl,
      });
      return {
        url: cfg.lastRandomUrl,
        title: cfg.lastRandomTitle || cfg.lastRandomUrl,
      };
    } catch {
      return null;
    }
  }

  public static async getRandomUrlWithTitle(
    sourceType: RandomListSource,
    maxItems: number,
    targetMediaType?: 'movie' | 'tv',
    libraryCache?: LibraryItemsCache,
    configId?: string,
    theme?: string
  ): Promise<{ url: string; title: string } | null> {
    // Country themes ("italian cinema") keep country lists in validation
    this.drawAllowsCountry = themeAllowsCountry(theme);
    this.drawAllowsRanking = themeAllowsRanking(theme);
    this.drawMinMatches = await this.rowMinMatches(configId);
    const row = await this.rowNames(configId);
    this.drawTakenNames = row?.taken ?? null;
    this.drawTitlePrefix = row?.prefix ?? '';
    this.drawNameSkips = 0;
    try {
      const result = await this.drawUrlWithTitle(
        sourceType,
        maxItems,
        targetMediaType,
        libraryCache,
        configId,
        theme
      );
      if (result || !this.drawNameSkips || !row) return result;
      // Every list of this theme is named like another row of the library,
      // which Plex refuses as title: play another theme of the rotation
      for (const other of otherThemes(row.themes, theme)) {
        logger.info(
          `Theme "${theme}" only had lists named like another row, drawing "${other}" instead`,
          { label: 'RandomListManager', configId }
        );
        this.drawAllowsCountry = themeAllowsCountry(other);
        this.drawAllowsRanking = themeAllowsRanking(other);
        this.drawNameSkips = 0;
        const alt = await this.drawUrlWithTitle(
          sourceType,
          maxItems,
          targetMediaType,
          libraryCache,
          configId,
          other
        );
        if (alt) return alt;
      }
      return null;
    } finally {
      this.drawAllowsCountry = false;
      this.drawAllowsRanking = false;
      this.drawMinMatches = 4;
      this.drawTakenNames = null;
      this.drawTitlePrefix = '';
      this.drawNameSkips = 0;
    }
  }

  // Names of the library's other rows (lower case), while a row draws whose
  // Plex title is the list's name. Plex refuses a title that another
  // collection of the library has (409), after the items were swapped.
  private static drawTakenNames: Set<string> | null = null;
  private static drawTitlePrefix = '';
  private static drawNameSkips = 0;
  private static readonly MAX_NAME_SKIPS = 10;

  /** A drawn list whose title another row of the library already has */
  private static titleTaken(title: string): boolean {
    if (!this.drawTakenNames) return false;
    const name = (
      this.drawTitlePrefix ? `${this.drawTitlePrefix} ${title}` : title
    )
      .trim()
      .toLowerCase();
    return this.drawTakenNames.has(name);
  }

  private static async rowNames(configId?: string): Promise<{
    taken: Set<string>;
    prefix: string;
    themes: string[];
  } | null> {
    if (!configId) return null;
    const { getSettings } = await import('@server/lib/settings');
    const configs = getSettings().plex.collectionConfigs ?? [];
    const entry = this.resolveConfigEntry(configs, configId);
    if (!entry || entry.config.template !== 'DYNAMIC_RANDOM_TITLE') {
      return null;
    }
    const me = entry.config as unknown as CollectionConfig;
    return {
      taken: takenRowNames(configs, me),
      prefix: me.dynamicTitlePrefix ?? '',
      themes: me.program?.rotation?.themes ?? [],
    };
  }

  private static async drawUrlWithTitle(
    sourceType: RandomListSource,
    maxItems: number,
    targetMediaType?: 'movie' | 'tv',
    libraryCache?: LibraryItemsCache,
    configId?: string,
    theme?: string
  ): Promise<{ url: string; title: string } | null> {
    const picked = await this.takePickedList(sourceType, configId);
    if (picked) return picked;
    const held = await this.heldPick(configId);
    if (held) return held;
    const next = await this.nextInOrder(sourceType, configId);
    if (next) return next;
    const kept = await this.keptDraw(configId);
    if (kept) return kept;
    // Re-draw when the title shows a chart (trending, popular, ...) or a
    // language other than English/German. A skipped list stays claimed for
    // this sync run, so the next draw prefers another one.
    const MAX_DRAWS = 5;
    let seasonSkips = 0;
    let fallback: { url: string; title: string } | null = null;
    for (let draw = 0; draw < MAX_DRAWS; draw++) {
      const result = await this.getRandomUrl(
        sourceType,
        maxItems,
        targetMediaType,
        libraryCache,
        configId,
        theme
      );
      if (!result) {
        return fallback;
      }

      const { own } = await this.getRowLists(configId);
      const mine = own.find(
        (l) => normalizeListUrl(l.url) === normalizeListUrl(result)
      );
      const libraryEntry = this.readListLibrary()[normalizeListUrl(result)];
      const curated = libraryEntry?.tags?.length;
      const title =
        mine?.title?.trim() ||
        (mine ? await this.listTitle(result).catch(() => null) : null) ||
        (await this.extractTitleFromUrl(result, sourceType));
      // Out of season (an autumn list in December): skip it, but take the
      // draw back so it comes again when its season starts
      const { getSettings } = await import('@server/lib/settings');
      setSeasonMode(getSettings().main?.programSeasons);
      if (!listInSeason(libraryEntry?.when, title)) {
        logger.info(
          `Skipping random ${sourceType} list out of season: ${title}`,
          {
            label: 'RandomListManager',
            url: result,
          }
        );
        if (configId) await this.forgetDraw(configId, result);
        if (seasonSkips++ < this.MAX_SEASON_SKIPS) draw--;
        continue;
      }
      // The site didn't answer: the title is only a stand-in, and Plex would
      // show "Letterboxd List". Take the draw back and try another list.
      if (
        /^(Letterboxd|Mdblist|Trakt|Trakt Official|TMDB|IMDb|Random) List$/i.test(
          title.trim()
        )
      ) {
        logger.info(
          `Skipping random ${sourceType} list without a readable title`,
          { label: 'RandomListManager', url: result }
        );
        if (configId) await this.forgetDraw(configId, result);
        continue;
      }
      if (this.titleTaken(title)) {
        logger.info(
          `Skipping random ${sourceType} list, another row is called "${title}"`,
          { label: 'RandomListManager', url: result }
        );
        if (configId) await this.forgetDraw(configId, result);
        if (this.drawNameSkips++ < this.MAX_NAME_SKIPS) draw--;
        continue;
      }
      // The user's own and re-tagged lists skip the title filters
      if (
        mine ||
        curated ||
        (isAllowedListTitle(title, themeAllowsCountry(theme)) &&
          !isChartListTitle(title, themeAllowsRanking(theme)))
      ) {
        if (configId)
          await this.persistLastRandomTitle(configId, title, result);
        return { url: result, title };
      }
      logger.info(`Skipping random ${sourceType} list by title: ${title}`, {
        label: 'RandomListManager',
        url: result,
      });
      fallback ??= { url: result, title };
    }
    if (fallback && configId) {
      await this.persistLastRandomTitle(configId, fallback.title, fallback.url);
    }
    return fallback;
  }

  /**
   * Extract title from a list URL using the same logic as the fetch-title endpoint
   */
  /** The list's own title, read from its page or the MDBList pool */
  public static async listTitle(url: string): Promise<string | null> {
    const tmdbList = url.match(TMDB_LIST)?.[1];
    if (tmdbList) {
      try {
        const { default: TmdbAPI } = await import('@server/api/themoviedb');
        return (await new TmdbAPI().getList({ listId: tmdbList })).name || null;
      } catch {
        return null;
      }
    }
    const source = url.includes('mdblist.com') ? 'mdblist' : 'letterboxd';
    if (source === 'mdblist') {
      const known = this.readMdblistPool().lists.find(
        (l) => normalizeListUrl(l.url) === normalizeListUrl(url)
      );
      if (known) return known.name;
      const m = url.match(/mdblist\.com\/lists\/([^/]+)\/([^/?#]+)/i);
      const { getSettings } = await import('@server/lib/settings');
      const apiKey = getSettings().mdblist?.apiKey;
      if (m && apiKey) {
        try {
          const { default: MDBListAPI } = await import('@server/api/mdblist');
          const lists = await new MDBListAPI(apiKey).getUserListsByUsername(
            m[1]
          );
          const hit = lists.find(
            (l) => l.slug?.toLowerCase() === m[2].toLowerCase()
          );
          if (hit?.name) return hit.name;
        } catch {
          /* fall back to the name in the link */
        }
      }
      return null;
    }
    const title = await this.extractTitleFromUrl(url, source);
    return /^(Letterboxd|Mdblist) List$/i.test(title) ? null : title;
  }

  private static async extractTitleFromUrl(
    url: string,
    sourceType: RandomListSource
  ): Promise<string> {
    try {
      switch (sourceType) {
        case 'trakt': {
          const TraktAPI = (await import('@server/api/trakt')).default;
          const { getSettings } = await import('@server/lib/settings');
          const settings = getSettings();

          const traktClientId =
            settings.trakt.clientId || settings.trakt.apiKey;
          if (!traktClientId) {
            return 'Trakt List';
          }

          const traktClient = new TraktAPI({
            clientId: traktClientId,
            accessToken: settings.trakt.accessToken,
            clientSecret: settings.trakt.clientSecret,
            refreshToken: settings.trakt.refreshToken,
            tokenExpiresAt: settings.trakt.tokenExpiresAt,
            redirectUri: buildTraktRedirectUri(settings),
            onTokenRefreshed: (tokens) => persistTraktTokens(settings, tokens),
          });

          // Parse the URL to extract username and list slug (supports both trakt.tv and app.trakt.tv)
          const userListMatch = url.match(
            /(?:app\.)?trakt\.tv\/users\/([^/]+)\/lists\/([^/?]+)/
          );
          const officialListMatch = url.match(
            /(?:app\.)?trakt\.tv\/lists\/official\/([^/?]+)/
          );

          try {
            if (userListMatch) {
              const [, username, listSlug] = userListMatch;
              // Extract domain to preserve original URL format (trakt.tv or app.trakt.tv)
              const domain = url.includes('app.trakt.tv')
                ? 'app.trakt.tv'
                : 'trakt.tv';
              const listMetadata = await traktClient.getListMetadata(
                `https://${domain}/users/${username}/lists/${listSlug}`
              );
              return listMetadata.name || 'Trakt List';
            } else if (officialListMatch) {
              // For official lists, we might need different handling
              return 'Trakt Official List';
            }
          } catch (error) {
            // Fallback to slug conversion if API call fails
            const match = userListMatch || officialListMatch;
            if (match && match[2]) {
              return match[2]
                .replace(/-/g, ' ')
                .replace(/\b\w/g, (l: string) => l.toUpperCase());
            }
          }

          return 'Trakt List';
        }

        case 'tmdb': {
          const TheMovieDb = (await import('@server/api/themoviedb')).default;
          const tmdbClient = new TheMovieDb();

          const urlMatch = url.match(/themoviedb\.org\/collection\/(\d+)/);
          if (urlMatch) {
            const collectionId = parseInt(urlMatch[1]);
            const collection = await tmdbClient.getCollection({ collectionId });
            return collection.name;
          }
          return 'TMDB Collection';
        }

        case 'imdb': {
          const { ImdbAxiosClient } = await import(
            '@server/lib/collections/utils/ImdbAxiosClient'
          );
          const axiosInstance = await ImdbAxiosClient.getInstance();
          const response = await axiosInstance.get(url, { timeout: 15000 });

          // Extract title from HTML using the same logic as fetch-title endpoint
          const titleMatch = response.data.match(/<title>([^<]+)<\/title>/i);
          if (titleMatch) {
            let title = titleMatch[1].replace(' - IMDb', '').trim();

            // Decode HTML entities (same as Letterboxd)
            title = title
              .replace(/&lrm;|&rlm;|[\u200e\u200f]/g, '') // Remove left-to-right/right-to-left marks
              .replace(/&rlm;/g, '') // Remove right-to-left mark
              .replace(/&bull;/g, '•') // Replace bullet entity with actual bullet
              .replace(/&ndash;/g, '–') // Replace en-dash
              .replace(/&mdash;/g, '—') // Replace em-dash
              .replace(/&hellip;/g, '…') // Replace ellipsis
              .replace(/&quot;/g, '"') // Replace quotes
              .replace(/&#0?39;/g, "'") // Replace apostrophe (with or without leading zero)
              .replace(/&#x27;/g, "'") // Replace hex-encoded apostrophe
              .replace(/&amp;/g, '&') // Replace ampersand (do this last)
              .replace(/&lt;/g, '<')
              .replace(/&gt;/g, '>');

            return title;
          }

          return 'IMDb List';
        }

        case 'letterboxd': {
          const { getSettings } = await import('@server/lib/settings');
          const usePlainHttpTitle =
            getSettings().main.letterboxdUsePlainHttp ?? true;
          let html: string;
          if (usePlainHttpTitle) {
            const { LetterboxdHttpClient } = await import(
              '@server/lib/collections/utils/LetterboxdHttpClient'
            );
            html = await LetterboxdHttpClient.fetchPage(url);
          } else {
            const { CloudflareSolver } = await import(
              '@server/lib/collections/utils/CloudflareSolver'
            );
            html = await CloudflareSolver.fetchPage(url);
          }

          // Extract title from HTML and clean it up using same logic as fetch-title endpoint
          const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
          if (titleMatch) {
            let rawTitle = titleMatch[1];

            // Decode HTML entities
            rawTitle = rawTitle
              .replace(/&lrm;|&rlm;|[\u200e\u200f]/g, '') // Remove left-to-right/right-to-left marks
              .replace(/&rlm;/g, '') // Remove right-to-left mark
              .replace(/&bull;/g, '•') // Replace bullet entity with actual bullet
              .replace(/&ndash;/g, '–') // Replace en-dash
              .replace(/&mdash;/g, '—') // Replace em-dash
              .replace(/&hellip;/g, '…') // Replace ellipsis
              .replace(/&quot;/g, '"') // Replace quotes
              .replace(/&#0?39;/g, "'") // Replace apostrophe (with or without leading zero)
              .replace(/&#x27;/g, "'") // Replace hex-encoded apostrophe
              .replace(/&amp;/g, '&') // Replace ampersand (do this last)
              .replace(/&lt;/g, '<')
              .replace(/&gt;/g, '>');

            // Extract list name (everything before " • Letterboxd" or ", a list of films by")
            const patterns = [
              /^(.*?),\s*a\s+list\s+of\s+films?\s+by/i, // ", a list of films by"
              /^(.*?)\s*•\s*Letterboxd/i, // " • Letterboxd"
              /^(.*?)\s*-\s*Letterboxd/i, // " - Letterboxd"
              /^(.*?)\s*\|\s*Letterboxd/i, // " | Letterboxd"
            ];

            for (const pattern of patterns) {
              const match = rawTitle.match(pattern);
              if (match && match[1]) {
                return match[1].trim();
              }
            }

            // If no pattern matched, use fallback cleanup
            return rawTitle
              .replace(/\s*•\s*Letterboxd.*$/i, '') // Remove " • Letterboxd" suffix
              .replace(/\s*-\s*Letterboxd.*$/i, '') // Remove " - Letterboxd" suffix
              .replace(/\s*\|\s*Letterboxd.*$/i, '') // Remove " | Letterboxd" suffix
              .trim();
          }

          return 'Letterboxd List';
        }

        case 'mdblist': {
          const key = normalizeListUrl(url);
          const known = this.readMdblistPool().lists.find(
            (l) => normalizeListUrl(l.url) === key
          );
          return known?.name || 'MDBList List';
        }

        default:
          return 'Random List';
      }
    } catch (error) {
      logger.warn(`Failed to extract title from ${sourceType} URL: ${url}`, {
        label: 'RandomListManager',
        sourceType,
        url,
        error: error instanceof Error ? error.message : String(error),
      });
      return `${sourceType.charAt(0).toUpperCase() + sourceType.slice(1)} List`;
    }
  }

  /**
   * Resolve a configId to the real config entry. Multi-source temp configs use
   * the format `${parentId}-${sourceId}` — strip the suffix to find the parent.
   */
  /** The row's own settings: lists it added, lists it blocked */
  private static async getRowLists(configId?: string): Promise<{
    own: { url: string; title?: string; tags?: string[] }[];
    liked: { url: string; title?: string; tags?: string[] }[];
    ownOnly: boolean;
    blocked: Set<string>;
  }> {
    const empty = {
      own: [],
      liked: [],
      ownOnly: false,
      blocked: new Set<string>(),
    };
    if (!configId) return empty;
    try {
      const { getSettings } = await import('@server/lib/settings');
      const entry = this.resolveConfigEntry(
        getSettings().plex.collectionConfigs || [],
        configId
      );
      if (!entry) return empty;
      const c = entry.config as {
        ownLists?: { url: string; title?: string; tags?: string[] }[];
        ownListsOnly?: boolean;
        blockedLists?: string[];
        likedLists?: { url: string; title?: string; tags?: string[] }[];
      };
      return {
        own: Array.isArray(c.ownLists) ? c.ownLists : [],
        liked: Array.isArray(c.likedLists) ? c.likedLists : [],
        ownOnly: !!c.ownListsOnly,
        blocked: new Set((c.blockedLists ?? []).map(normalizeListUrl)),
      };
    } catch {
      return empty;
    }
  }

  /**
   * The found lists a draw may use. A row that plays only its custom lists
   * (Only, or no tags) skips the pool, which can take minutes to refresh.
   */
  private static async getPoolUrls(
    configId: string | undefined,
    sourceType: RandomListSource,
    mediaType: 'movie' | 'tv' | undefined,
    theme?: string
  ): Promise<string[]> {
    const { own, ownOnly } = await this.getRowLists(configId);
    const mine = own.filter((l) => ownListFits(l.url, sourceType));
    if (mine.length > 0 && (ownOnly || !theme?.trim())) return [];
    return this.getRandomUrls(sourceType, mediaType, theme);
  }

  /**
   * Mix the row's own lists into the candidates (only those whose tags fit
   * today's theme, when they have tags) and drop the lists it blocked.
   */
  private static async applyRowLists(
    configId: string | undefined,
    sourceType: RandomListSource,
    urls: string[],
    theme?: string
  ): Promise<string[]> {
    const { own, liked, ownOnly, blocked } = await this.getRowLists(configId);
    for (const key of this.blockedListKeys()) blocked.add(key);
    const mine = own.filter((l) => ownListFits(l.url, sourceType));
    let fitting = mine;
    // Lists marked "again": back under the theme they were liked for
    let likedFitting = liked.filter((l) => ownListFits(l.url, sourceType));
    if (theme?.trim()) {
      const { themeTags, flatTags, tagMatches } = await import(
        '@server/lib/collections/program/schedule'
      );
      const wanted = themeTags(theme);
      const fits = (l: { tags?: string[] }) =>
        wanted.some((w) => tagMatches(w, flatTags(l.tags ?? [])));
      const tagged = mine.filter(fits);
      const untagged = mine.filter((l) => !(l.tags ?? []).length);
      fitting = tagged.length > 0 ? tagged : ownOnly ? mine : untagged;
      likedFitting = likedFitting.filter(
        (l) => !(l.tags ?? []).length || fits(l)
      );
    } else {
      likedFitting = likedFitting.filter((l) => !(l.tags ?? []).length);
    }
    // A row without tags that has custom lists rotates only those
    const onlyMine = ownOnly || (!theme?.trim() && mine.length > 0);
    const base = onlyMine && mine.length + likedFitting.length > 0 ? [] : urls;
    const seen = new Set<string>();
    const result: string[] = [];
    for (const url of [
      ...fitting.map((l) => l.url),
      ...likedFitting.map((l) => l.url),
      ...base,
    ]) {
      const key = normalizeListUrl(url);
      if (seen.has(key) || blocked.has(key)) continue;
      seen.add(key);
      result.push(url);
    }
    return result;
  }

  /** Remember the title of the list a row shows now */
  private static async persistLastRandomTitle(
    configId: string,
    title: string,
    url: string
  ): Promise<void> {
    try {
      const { getSettings } = await import('@server/lib/settings');
      const settings = getSettings();
      const configs = settings.plex.collectionConfigs || [];
      const entry = this.resolveConfigEntry(configs, configId);
      if (!entry) return;
      // Keep the real title of an own list that was added as a bare link
      const current = configs[entry.index] as {
        ownLists?: { url: string; title?: string; tags?: string[] }[];
      };
      const ownLists = current.ownLists?.map((l) =>
        !l.title && normalizeListUrl(l.url) === normalizeListUrl(url)
          ? { ...l, title }
          : l
      );
      // The row's history shows titles, not links
      const history = (
        configs[entry.index] as { randomListHistory?: RandomListHistoryEntry[] }
      ).randomListHistory?.map((h, i, all) =>
        i === all.length - 1 &&
        normalizeListUrl(h.url) === normalizeListUrl(url)
          ? { ...h, title }
          : h
      );
      configs[entry.index] = {
        ...configs[entry.index],
        ...(ownLists ? { ownLists } : {}),
        ...(history ? { randomListHistory: history } : {}),
        lastRandomTitle: title,
        lastRandomDrawnAt: new Date().toISOString(),
      } as (typeof configs)[number];
      settings.plex.collectionConfigs = configs;
      settings.save();
    } catch (error) {
      logger.warn('Failed to persist lastRandomTitle', {
        label: 'RandomListManager',
        configId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private static resolveConfigEntry(
    configs: { id: string }[],
    configId: string
  ): { config: Record<string, unknown>; index: number } | undefined {
    let idx = configs.findIndex((c) => c.id === configId);
    if (idx === -1) {
      const dashIdx = configId.lastIndexOf('-');
      if (dashIdx > 0) {
        const parentId = configId.substring(0, dashIdx);
        idx = configs.findIndex((c) => c.id === parentId);
      }
    }
    if (idx === -1) return undefined;
    return { config: configs[idx] as Record<string, unknown>, index: idx };
  }

  /**
   * Take back a draw that was rejected (too few library titles): the list
   * keeps no cooldown for this row and is counted again on the next draw.
   * It stays claimed for this sync run, so the redraw picks another one.
   */
  public static async forgetDraw(configId: string, url: string): Promise<void> {
    try {
      const { getSettings } = await import('@server/lib/settings');
      const settings = getSettings();
      const configs = settings.plex.collectionConfigs || [];
      const entry = this.resolveConfigEntry(configs, configId);
      if (!entry) return;
      const cfg = configs[entry.index] as {
        lastRandomUrl?: string;
        randomListHistory?: RandomListHistoryEntry[];
      };
      const key = normalizeListUrl(url);
      const history = [...(cfg.randomListHistory ?? [])];
      for (let i = history.length - 1; i >= 0; i--) {
        if (normalizeListUrl(history[i].url) === key) {
          history.splice(i, 1);
          break;
        }
      }
      // The row shows the list before again: its title goes back with it
      const rolledBack =
        !!cfg.lastRandomUrl && normalizeListUrl(cfg.lastRandomUrl) === key;
      const previous = history[history.length - 1];
      configs[entry.index] = {
        ...configs[entry.index],
        randomListHistory: history,
        lastRandomUrl: rolledBack ? previous?.url : cfg.lastRandomUrl,
        ...(rolledBack && {
          lastRandomTitle: previous?.title ?? previous?.url,
        }),
      } as (typeof configs)[number];
      settings.plex.collectionConfigs = configs;
      settings.save();
    } catch (error) {
      logger.warn('Failed to take back a rejected draw', {
        label: 'RandomListManager',
        configId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** How long a list check (enough library titles) stays valid */
  private static readonly VALIDATED_TTL = 3 * 24 * 60 * 60 * 1000;
  /** Fresh lists checked per row and theme by the nightly preparation */
  private static readonly PREPARE_PER_ROW = 2;
  private static readonly PREPARE_MAX_CHECKS = 6;

  private static validatedPath(): string | null {
    return this.configDir ? path.join(this.configDir, 'validated.json') : null;
  }

  private static readValidated(): Record<string, ValidatedEntry> {
    const file = this.validatedPath();
    if (!file || !fs.existsSync(file)) return {};
    try {
      const parsed = this.readJsonFile(file);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private static rememberValidated(
    url: string,
    ok: boolean,
    title?: string,
    hits?: number
  ): void {
    const file = this.validatedPath();
    if (!file) return;
    try {
      const now = Date.now();
      const entries: Record<string, ValidatedEntry> = {};
      // Drop old checks so the file stays small
      for (const [key, entry] of Object.entries(this.readValidated())) {
        if (now - entry.at < this.VALIDATED_TTL) entries[key] = entry;
      }
      entries[normalizeListUrl(url)] = { ok, at: now, title, hits };
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(entries));
      fs.renameSync(tmp, file);
      this.jsonCache.delete(file);
    } catch (error) {
      logger.debug('Failed to remember list check', {
        label: 'RandomListManager',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Nightly preparation: refresh theme pools that are due soon and check a
   * few fresh Letterboxd lists per row for today's and tomorrow's theme, so
   * daytime draws find a checked list without slow solver fetches.
   */
  public static async prepareRows(
    libraryCache: LibraryItemsCache,
    now: Date = new Date()
  ): Promise<{ rows: number; checked: number; ready: number }> {
    const { getSettings } = await import('@server/lib/settings');
    const { resolveActiveTheme } = await import(
      '@server/lib/collections/program/schedule'
    );
    const { getCollectionMediaType } = await import(
      '@server/lib/collections/core/CollectionUtilities'
    );
    const configs = (getSettings().plex.collectionConfigs ?? []).filter(
      (c) =>
        c.subtype === 'random' &&
        (c.type === 'letterboxd' || c.type === 'mdblist')
    );
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    let checked = 0;
    let ready = 0;
    this.themeMaxAge = this.THEME_TTL - 36 * 60 * 60 * 1000;
    try {
      for (const config of configs) {
        const sourceType = config.type as 'letterboxd' | 'mdblist';
        const mediaType = getCollectionMediaType(config);
        const themes = new Set(
          [now, tomorrow].map(
            (d) =>
              resolveActiveTheme(config.program, config.randomTheme, d)
                ?.theme ?? ''
          )
        );
        for (const theme of themes) {
          // Refreshes pools that are due within a day and a half
          const urls = await this.applyRowLists(
            config.id,
            sourceType,
            await this.getPoolUrls(
              config.id,
              sourceType,
              mediaType,
              theme || undefined
            ),
            theme || undefined
          );
          if (sourceType !== 'letterboxd' || mediaType !== 'movie') continue;
          const usage = await this.getRandomListUsage(config.id, sourceType);
          const { ranked, freshCount } = this.rankRandomCandidates(urls, usage);
          const validated = this.readValidated();
          this.drawMinMatches = this.drawNeedFor(config);
          this.drawPageChecks = 0;
          let rowReady = ranked
            .slice(0, freshCount)
            .filter(
              (u) =>
                this.checkedEnough(
                  validated[normalizeListUrl(u)],
                  this.drawMinMatches
                ) === true
            ).length;
          let rowChecks = 0;
          this.drawAllowsCountry = themeAllowsCountry(theme);
          this.drawAllowsRanking = themeAllowsRanking(theme);
          for (const url of ranked.slice(0, freshCount)) {
            if (
              rowReady >= this.PREPARE_PER_ROW ||
              rowChecks >= this.PREPARE_MAX_CHECKS
            ) {
              break;
            }
            if (
              this.checkedEnough(
                validated[normalizeListUrl(url)],
                this.drawMinMatches
              ) !== undefined
            ) {
              continue;
            }
            rowChecks++;
            checked++;
            if (
              await this.validateUrlForMediaType(
                url,
                sourceType,
                mediaType,
                9999,
                libraryCache
              )
            ) {
              rowReady++;
            }
          }
          ready += rowReady;
        }
      }
    } finally {
      this.themeMaxAge = this.THEME_TTL;
      this.drawAllowsCountry = false;
      this.drawAllowsRanking = false;
      this.drawMinMatches = 4;
      this.drawPageChecks = 0;
    }
    logger.info(
      `Prepared random rows: ${checked} lists checked, ${ready} ready`,
      { label: 'RandomListManager', rows: configs.length }
    );
    return { rows: configs.length, checked, ready };
  }

  /** Share of a row's titles another row may already show (near duplicate) */
  public static readonly ROW_OVERLAP_LIMIT = 0.5;

  private static rowItemsPath(): string | null {
    return this.configDir ? path.join(this.configDir, 'row-items.json') : null;
  }

  private static readRowItems(): Record<string, RowItemsEntry> {
    const file = this.rowItemsPath();
    if (!file || !fs.existsSync(file)) return {};
    try {
      const parsed = this.readJsonFile(file);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  /** The list a row drew last */
  public static async currentDrawUrl(
    configId: string
  ): Promise<string | undefined> {
    const { getSettings } = await import('@server/lib/settings');
    const configs = getSettings().plex.collectionConfigs || [];
    const cfg = this.resolveConfigEntry(configs, configId)?.config as
      | { lastRandomUrl?: string }
      | undefined;
    return cfg?.lastRandomUrl;
  }

  /** The list a row's remembered titles came from */
  public static rememberedRowUrl(configId: string): string | undefined {
    return this.readRowItems()[configId]?.url;
  }

  /** Remember which library titles a random row shows now */
  public static rememberRowItems(
    configId: string,
    url: string | undefined,
    ratingKeys: string[]
  ): void {
    const file = this.rowItemsPath();
    if (!file) return;
    try {
      const rows = { ...this.readRowItems() };
      rows[configId] = { url, keys: ratingKeys, at: Date.now() };
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(rows));
      fs.renameSync(tmp, file);
      this.jsonCache.delete(file);
    } catch (error) {
      logger.warn('Failed to remember row items', {
        label: 'RandomListManager',
        configId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Find another row that is on air and already shows most of these titles
   * (e.g. two "Top 250" lists at once). Rows without remembered items and
   * rows that are off air don't count.
   */
  public static async findOverlappingRow(
    configId: string,
    ratingKeys: string[]
  ): Promise<{ configId: string; name: string; share: number } | null> {
    if (ratingKeys.length === 0) return null;
    const rows = this.readRowItems();
    const { getSettings } = await import('@server/lib/settings');
    const configs = getSettings().plex.collectionConfigs || [];
    const mine = new Set(ratingKeys);
    let best: { configId: string; name: string; share: number } | null = null;
    const myIndex = this.resolveConfigEntry(configs, configId)?.index;
    for (const [rowId, other] of Object.entries(rows)) {
      if (rowId === configId) continue;
      const entry = this.resolveConfigEntry(configs, rowId);
      if (!entry || entry.index === myIndex) continue;
      const cfg = entry.config as { name?: string; isActive?: boolean };
      if (cfg.isActive === false) continue;
      if (!Array.isArray(other?.keys) || other.keys.length === 0) continue;
      let shared = 0;
      for (const key of other.keys) if (mine.has(key)) shared++;
      // Share of this row's titles; a handful in common is fine
      if (shared < 5) continue;
      const share = shared / mine.size;
      if (share > (best?.share ?? 0)) {
        best = { configId: rowId, name: cfg.name ?? rowId, share };
      }
    }
    return best && best.share > this.ROW_OVERLAP_LIMIT ? best : null;
  }

  /**
   * Persist the selected random URL on the config so the next sync can avoid it
   */
  private static async persistLastRandomUrl(
    configId: string,
    url: string
  ): Promise<void> {
    try {
      const { getSettings } = await import('@server/lib/settings');
      const settings = getSettings();
      const configs = settings.plex.collectionConfigs || [];
      const entry = this.resolveConfigEntry(configs, configId);
      if (entry) {
        const updated = {
          ...configs[entry.index],
        } as (typeof configs)[number] & {
          lastRandomUrl?: string;
        };
        updated.lastRandomUrl = url;
        const history = [
          ...((updated as { randomListHistory?: RandomListHistoryEntry[] })
            .randomListHistory ?? []),
          { url, usedAt: new Date().toISOString() },
        ].slice(-this.RANDOM_LIST_HISTORY_MAX);
        (
          updated as { randomListHistory?: RandomListHistoryEntry[] }
        ).randomListHistory = history;
        configs[entry.index] = updated;
        settings.plex.collectionConfigs = configs;
        settings.save();
      }
    } catch (error) {
      logger.warn('Failed to persist lastRandomUrl', {
        label: 'RandomListManager',
        configId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Default days before a random list may be picked again by the same collection */
  public static readonly DEFAULT_RANDOM_LIST_COOLDOWN_DAYS = 90;
  private static readonly RANDOM_LIST_HISTORY_MAX = 1000;

  /**
   * Work out which URLs a random pick for this config should avoid:
   * - `inUse`: lists any *other* collection currently shows (custom list
   *   URLs anywhere in their config, plus their current random pick)
   * - `coolingDown`: lists this collection used within its cooldown window
   * - `lastUsed`: when this collection last used each list (for LRU fallback)
   * All sets hold normalized URLs (see normalizeListUrl).
   */
  private static async getRandomListUsage(
    configId?: string,
    sourceType?: RandomListSource
  ): Promise<{
    inUse: Set<string>;
    coolingDown: Set<string>;
    lastUsed: Map<string, number>;
    favorites: Set<string>;
    liked: Set<string>;
  }> {
    const inUse = new Set<string>();
    const coolingDown = new Set<string>();
    const lastUsed = new Map<string, number>();
    // The user's lists: the row's custom lists and lists kept in the library
    const favorites = new Set<string>();
    // Lists the user marked to come again (after the usual cooldown)
    const liked = new Set<string>();
    try {
      const { getSettings } = await import('@server/lib/settings');
      const configs = (getSettings().plex.collectionConfigs || []) as {
        id: string;
      }[];
      const own = configId
        ? this.resolveConfigEntry(configs, configId)
        : undefined;

      const listPattern =
        /^(https?:\/\/)?(www\.)?(letterboxd\.com\/[^/]+\/list\/|mdblist\.com\/lists\/[^/]+\/[^/]+|trakt\.tv\/users\/[^/]+\/lists\/|imdb\.com\/(.*\/)?list\/ls|themoviedb\.org\/collection\/)/i;
      const scan = (value: unknown, key?: string): void => {
        if (key === 'randomListHistory') return;
        if (typeof value === 'string') {
          if (listPattern.test(value.trim())) {
            inUse.add(normalizeListUrl(value));
          }
        } else if (Array.isArray(value)) {
          value.forEach((v) => scan(v));
        } else if (value && typeof value === 'object') {
          for (const [k, v] of Object.entries(value)) scan(v, k);
        }
      };
      configs.forEach((c, i) => {
        if (own && i === own.index) return;
        scan(c);
      });

      const ownCfg = (own?.config ?? {}) as {
        lastRandomUrl?: string;
        randomListCooldownDays?: number;
        randomListHistory?: { url: string; usedAt: string }[];
      };
      const cooldownDays =
        typeof ownCfg.randomListCooldownDays === 'number' &&
        ownCfg.randomListCooldownDays >= 0
          ? ownCfg.randomListCooldownDays
          : this.DEFAULT_RANDOM_LIST_COOLDOWN_DAYS;
      const cutoff = Date.now() - cooldownDays * 24 * 60 * 60 * 1000;

      if (sourceType === 'letterboxd') {
        const legacy = this.readLetterboxdPool().legacy;
        if (legacy && legacy.since >= cutoff) {
          for (const url of legacy.urls) {
            const key = normalizeListUrl(url);
            coolingDown.add(key);
            if (!lastUsed.has(key)) lastUsed.set(key, legacy.since);
          }
        }
      }

      if (own) {
        const cfg = ownCfg;
        for (const entry of cfg.randomListHistory ?? []) {
          const t = Date.parse(entry.usedAt);
          if (!entry.url || isNaN(t)) continue;
          const key = normalizeListUrl(entry.url);
          lastUsed.set(key, Math.max(lastUsed.get(key) ?? 0, t));
          if (t >= cutoff) coolingDown.add(key);
        }
        // Configs from before the history existed only know their last pick
        if (cfg.lastRandomUrl) {
          const key = normalizeListUrl(cfg.lastRandomUrl);
          coolingDown.add(key);
          if (!lastUsed.has(key)) lastUsed.set(key, Date.now());
        }

        const rowCfg = own.config as {
          ownLists?: { url: string }[];
          likedLists?: { url: string }[];
        };
        for (const l of rowCfg.ownLists ?? [])
          favorites.add(normalizeListUrl(l.url));
        for (const l of rowCfg.likedLists ?? [])
          liked.add(normalizeListUrl(l.url));
      }
      for (const [key, e] of Object.entries(this.readListLibrary())) {
        if (e.tags?.length && !e.blocked) favorites.add(key);
      }
      // Favorites come back sooner than found lists
      const favoriteCutoff =
        Date.now() - this.FAVORITE_COOLDOWN_DAYS * 24 * 60 * 60 * 1000;
      for (const key of favorites) {
        if (
          coolingDown.has(key) &&
          (lastUsed.get(key) ?? Date.now()) < favoriteCutoff
        ) {
          coolingDown.delete(key);
        }
      }
    } catch (error) {
      logger.debug('Failed to read random list usage', {
        label: 'RandomListManager',
        configId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return { inUse, coolingDown, lastUsed, favorites, liked };
  }

  /**
   * Order candidates by preference: fresh lists (random order) first, then
   * lists only blocked by this collection's cooldown (least recently used
   * first), then lists other collections show. Lists already claimed in this
   * sync run go last.
   */
  private static rankRandomCandidates(
    urls: string[],
    usage: {
      inUse: Set<string>;
      coolingDown: Set<string>;
      lastUsed: Map<string, number>;
      favorites?: Set<string>;
      liked?: Set<string>;
    },
    random: () => number = Math.random
  ): { ranked: string[]; freshCount: number } {
    this.drawFavorites = usage.favorites ?? new Set();
    const shuffle = <T>(arr: T[]): T[] => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    };
    const fresh: string[] = [];
    const cooling: string[] = [];
    const inUse: string[] = [];
    const claimed: string[] = [];
    for (const url of urls) {
      const key = normalizeListUrl(url);
      if (this.syncRunSelectedUrls.has(url)) claimed.push(url);
      else if (usage.inUse.has(key)) inUse.push(url);
      else if (usage.coolingDown.has(key)) cooling.push(url);
      else fresh.push(url);
    }
    const lru = (a: string, b: string) =>
      (usage.lastUsed.get(normalizeListUrl(a)) ?? 0) -
      (usage.lastUsed.get(normalizeListUrl(b)) ?? 0);
    const isFavorite = (u: string) =>
      !!usage.favorites?.has(normalizeListUrl(u));
    const isLiked = (u: string) =>
      !isFavorite(u) && !!usage.liked?.has(normalizeListUrl(u));
    // The more lists the user marked, the more often one of them goes first
    const marked = urls.filter((u) => isFavorite(u) || isLiked(u)).length;
    const favoritesFirst =
      marked > 0 && random() * 100 < this.markedShare(marked);
    const freshOrder = shuffle(fresh);
    // Lists checked overnight first: the draw needs no slow page fetch
    const validated = this.readValidated();
    const prepared = (u: string) => {
      return this.checkedEnough(
        validated[normalizeListUrl(u)],
        this.drawMinMatches
      )
        ? 1
        : 0;
    };
    freshOrder.sort((a, b) => prepared(b) - prepared(a));
    if (favoritesFirst) {
      // A starred list weighs three times a list marked "again"
      const weight = (u: string) => (isFavorite(u) ? 3 : isLiked(u) ? 1 : 0);
      const total = freshOrder.reduce((sum, u) => sum + weight(u), 0);
      let pick = random() * total;
      const first = freshOrder.find((u) => {
        pick -= weight(u);
        return weight(u) > 0 && pick < 0;
      });
      freshOrder.sort((a, b) => Number(weight(b) > 0) - Number(weight(a) > 0));
      if (first) {
        freshOrder.splice(freshOrder.indexOf(first), 1);
        freshOrder.unshift(first);
      }
    }
    return {
      ranked: [
        ...freshOrder,
        ...shuffle(cooling).sort(lru),
        ...shuffle(inUse),
        ...shuffle(claimed),
      ],
      freshCount: fresh.length,
    };
  }

  /**
   * Get a random URL from available lists for a source type
   * Validates that the URL contains enough items of the target media type
   */
  public static async getRandomUrl(
    sourceType: RandomListSource,
    maxItems: number,
    targetMediaType?: 'movie' | 'tv',
    libraryCache?: LibraryItemsCache,
    configId?: string,
    theme?: string
  ): Promise<string | null> {
    const urls = await this.applyRowLists(
      configId,
      sourceType,
      await this.getPoolUrls(configId, sourceType, targetMediaType, theme),
      theme
    );
    const userConfig = this.readConfig(sourceType);
    const hasUserUrls =
      userConfig.enabled &&
      this.applyExclusions(sourceType, userConfig.urls, userConfig.excludes)
        .length > 0;
    const usesLibraryPool =
      sourceType === 'tmdb' &&
      !!libraryCache &&
      targetMediaType === 'movie' &&
      !hasUserUrls;
    const warnNoUrls = () =>
      logger.warn(`No random URLs available for source type: ${sourceType}`, {
        label: 'RandomListManager',
        sourceType,
      });
    if (urls.length === 0 && !usesLibraryPool) {
      warnNoUrls();
      return null;
    }

    // Lists other collections show, and lists this one used within its
    // cooldown, are avoided whenever a fresh list is available
    const usage = await this.getRandomListUsage(configId, sourceType);

    // If no media type validation needed, pick from unclaimed URLs
    if (!targetMediaType) {
      const { ranked, freshCount } = this.rankRandomCandidates(urls, usage);
      const selectedUrl = ranked[0];
      this.syncRunSelectedUrls.add(selectedUrl);
      if (configId) {
        await this.persistLastRandomUrl(configId, selectedUrl);
      }

      logger.info(`Selected random URL for ${sourceType}: ${selectedUrl}`, {
        label: 'RandomListManager',
        sourceType,
        selectedUrl,
        totalUrls: urls.length,
        freshCandidates: freshCount,
      });

      return selectedUrl;
    }

    // Early filtering for incompatible source/media type combinations
    if (
      (sourceType === 'letterboxd' || sourceType === 'tmdb') &&
      targetMediaType === 'tv'
    ) {
      logger.warn(
        `Source ${sourceType} does not support TV content, skipping validation attempts`,
        {
          label: 'RandomListManager',
          sourceType,
          targetMediaType,
        }
      );
      return null;
    }

    // For TMDB with library cache: use pre-filtered collections from user's library
    if (usesLibraryPool && libraryCache) {
      const libraryUrls = this.applyExclusions(
        'tmdb',
        await this.getTmdbCollectionsFromLibrary(libraryCache)
      );
      if (libraryUrls.length > 0) {
        const { ranked, freshCount } = this.rankRandomCandidates(
          libraryUrls,
          usage
        );
        const selectedUrl = ranked[0];
        this.syncRunSelectedUrls.add(selectedUrl);
        if (configId) {
          await this.persistLastRandomUrl(configId, selectedUrl);
        }
        logger.info(
          `Selected TMDB collection from user library: ${selectedUrl}`,
          {
            label: 'RandomListManager',
            selectedUrl,
            candidateCount: libraryUrls.length,
            freshCandidates: freshCount,
          }
        );
        return selectedUrl;
      }
    }

    if (urls.length === 0) {
      warnNoUrls();
      return null;
    }

    // Validate candidates in preference order (fresh lists first, then lists
    // past their best — see rankRandomCandidates) and take the first one with
    // enough items of the target media type. Capped at 500 validations.
    const { ranked, freshCount } = this.rankRandomCandidates(urls, usage);
    const maxAttempts = Math.min(500, ranked.length);
    const triedUrls = new Set<string>();
    this.drawPageChecks = 0;
    this.drawBest = null;
    this.drawSourceErrors = 0;
    if (configId) {
      for (const key of [...this.thinDraws]) {
        if (key.startsWith(`${configId}|`)) this.thinDraws.delete(key);
      }
    }

    for (let i = 0; i < maxAttempts; i++) {
      const selectedUrl = ranked[i];
      triedUrls.add(selectedUrl);
      if (this.drawSourceErrors >= this.MAX_SOURCE_ERRORS) {
        logger.warn(
          `${sourceType} could not be reached ${this.drawSourceErrors} times in a row, giving up this draw`,
          { label: 'RandomListManager', sourceType, triedUrls: triedUrls.size }
        );
        return null;
      }

      logger.debug(`Validating random URL (attempt ${i + 1}): ${selectedUrl}`, {
        label: 'RandomListManager',
        sourceType,
        targetMediaType,
        maxItems,
      });

      try {
        const isValid = await this.validateUrlForMediaType(
          selectedUrl,
          sourceType,
          targetMediaType,
          maxItems,
          libraryCache
        );
        if (!isValid) continue;

        this.syncRunSelectedUrls.add(selectedUrl);
        if (configId) {
          await this.persistLastRandomUrl(configId, selectedUrl);
        }
        const isFresh = i < freshCount;
        logger.info(
          isFresh
            ? `Selected validated random URL for ${sourceType}: ${selectedUrl}`
            : `No fresh ${sourceType} list available, reusing least recently used: ${selectedUrl}`,
          {
            label: 'RandomListManager',
            sourceType,
            targetMediaType,
            selectedUrl,
            attempt: i + 1,
            freshCandidates: freshCount,
          }
        );
        return selectedUrl;
      } catch (error) {
        logger.debug(`Failed to validate URL ${selectedUrl}:`, {
          label: 'RandomListManager',
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // Page budget used up: take the list with the most library films seen
    const best = this.drawBest as { url: string; hits: number } | null;
    if (sourceType === 'letterboxd' && best && best.hits > 0) {
      this.syncRunSelectedUrls.add(best.url);
      if (configId) {
        this.thinDraws.add(`${configId}|${normalizeListUrl(best.url)}`);
        await this.persistLastRandomUrl(configId, best.url);
      }
      logger.info(
        `No list with ${this.drawMinMatches} library films after ${this.drawPageChecks} page checks, taking the best one (${best.hits} films): ${best.url}`,
        { label: 'RandomListManager', sourceType, selectedUrl: best.url }
      );
      return best.url;
    }

    logger.warn(
      `Could not find valid random URL for ${sourceType} with ${targetMediaType} content after ${maxAttempts} attempts`,
      {
        label: 'RandomListManager',
        sourceType,
        targetMediaType,
        maxItems,
        triedUrls: triedUrls.size,
      }
    );

    return null;
  }

  /**
   * Get dynamically discovered URLs for a source type
   */
  private static async getDiscoveredUrls(
    sourceType: RandomListSource,
    targetMediaType?: 'movie' | 'tv'
  ): Promise<string[]> {
    if (sourceType === 'letterboxd') {
      // Letterboxd is movie-only; its pool persists and grows across syncs
      // The slug is the only title hint before fetching; the real title is
      // checked again during validation
      if (targetMediaType === 'tv') return [];
      return (await this.getLetterboxdPool()).filter((url) => {
        const slug = url.match(/\/list\/([^/]+)/)?.[1];
        if (!slug) return true;
        const words = slug.replace(/-/g, ' ');
        return isAllowedListTitle(words) && !isChartListTitle(words);
      });
    }
    if (sourceType === 'mdblist') {
      // MDBList pool persists and grows across syncs, split by media type
      const lists = await this.getMdblistPool();
      const wanted = targetMediaType === 'tv' ? 'show' : 'movie';
      return lists
        .filter((l) => !targetMediaType || l.mediatype === wanted)
        .filter(
          (l) =>
            isAllowedListTitle(l.name) &&
            !isChartListTitle(l.name) &&
            !this.MDBLIST_JUNK_NAME.test(l.name)
        )
        .map((l) => l.url);
    }

    const now = Date.now();
    const cacheKey = targetMediaType
      ? `${sourceType}-${targetMediaType}`
      : sourceType;
    const cached = this.discoveryCache.get(cacheKey);

    // Return cached results if still valid
    if (cached && now < cached.nextRefresh) {
      logger.debug(`Using cached discovered lists for ${sourceType}`, {
        label: 'RandomListManager',
        sourceType,
        count: cached.urls.length,
        cacheAge: Math.round((now - cached.lastDiscovered) / (1000 * 60 * 60)),
      });
      return cached.urls;
    }

    // Discover new lists
    logger.info(`Discovering new random lists for ${sourceType}...`, {
      label: 'RandomListManager',
      sourceType,
    });

    try {
      const discoveredUrls = await this.discoverLists(
        sourceType,
        targetMediaType
      );

      if (discoveredUrls.length > 0) {
        this.discoveryCache.set(cacheKey, {
          urls: discoveredUrls,
          lastDiscovered: now,
          nextRefresh: now + this.DISCOVERY_CACHE_TTL,
        });
      } else {
        // Negative cache: prevent retry storms when discovery is broken
        const prevFailures = cached?.failureCount ?? 0;
        this.discoveryCache.set(cacheKey, {
          urls: [],
          lastDiscovered: now,
          nextRefresh: now + this.NEGATIVE_CACHE_TTL,
          failureCount: prevFailures + 1,
        });
        logger.warn(
          `Discovery returned 0 results for ${sourceType}, negative-caching for ${
            this.NEGATIVE_CACHE_TTL / 3600000
          }h (failure #${prevFailures + 1})`,
          {
            label: 'RandomListManager',
            sourceType,
          }
        );
      }

      logger.info(
        `Discovered ${discoveredUrls.length} lists for ${sourceType}`,
        {
          label: 'RandomListManager',
          sourceType,
          count: discoveredUrls.length,
        }
      );

      return discoveredUrls;
    } catch (error) {
      logger.error(`Failed to discover lists for ${sourceType}`, {
        label: 'RandomListManager',
        sourceType,
        error: error instanceof Error ? error.message : String(error),
      });

      // Negative cache the error to prevent retry storms
      const prevFailures = cached?.failureCount ?? 0;
      this.discoveryCache.set(cacheKey, {
        urls: [],
        lastDiscovered: now,
        nextRefresh: now + this.NEGATIVE_CACHE_TTL,
        failureCount: prevFailures + 1,
      });

      // Return cached results if available, even if expired
      if (cached && cached.urls.length > 0) {
        logger.warn(
          `Using expired cache for ${sourceType} due to discovery failure`,
          {
            label: 'RandomListManager',
            sourceType,
            count: cached.urls.length,
          }
        );
        return cached.urls;
      }

      return [];
    }
  }

  /**
   * Discover lists dynamically for each source type
   */
  private static async discoverLists(
    sourceType: RandomListSource,
    targetMediaType?: 'movie' | 'tv'
  ): Promise<string[]> {
    switch (sourceType) {
      case 'trakt':
        return this.discoverTraktLists();
      case 'tmdb':
        return this.discoverTmdbCollections();
      case 'imdb':
        return this.discoverImdbLists(targetMediaType);
      case 'letterboxd':
        return this.discoverLetterboxdLists();
      case 'mdblist':
        return (await this.getMdblistPool()).map((l) => l.url);
      default:
        throw new Error(`Unknown source type: ${sourceType}`);
    }
  }

  /**
   * Discover Trakt lists using API endpoints
   */
  private static async discoverTraktLists(): Promise<string[]> {
    try {
      const { getSettings } = await import('@server/lib/settings');
      const settings = getSettings();
      const apiKey = settings.trakt.clientId || settings.trakt.apiKey;

      if (!apiKey) {
        logger.warn('Trakt API key not configured, skipping list discovery', {
          label: 'RandomListManager',
        });
        return [];
      }

      const { default: TraktAPI } = await import('@server/api/trakt');
      const traktClient = new TraktAPI({
        clientId: apiKey,
        accessToken: settings.trakt.accessToken,
        clientSecret: settings.trakt.clientSecret,
        refreshToken: settings.trakt.refreshToken,
        tokenExpiresAt: settings.trakt.tokenExpiresAt,
        redirectUri: buildTraktRedirectUri(settings),
        onTokenRefreshed: (tokens) => persistTraktTokens(settings, tokens),
      });

      const discoveredUrls: string[] = [];

      // 1. Get popular lists
      try {
        const popularLists = await traktClient.getPopularLists(50);
        for (const list of popularLists) {
          // API returns TraktListSummary directly
          if (list && list.privacy === 'public' && list.item_count > 10) {
            const url = `https://trakt.tv/users/${list.user.username}/lists/${list.ids.slug}`;
            discoveredUrls.push(url);
          }
        }
        logger.debug(`Found ${popularLists.length} popular Trakt lists`, {
          label: 'RandomListManager',
          added: popularLists.filter(
            (list) => list?.privacy === 'public' && list?.item_count > 10
          ).length,
        });
      } catch (error) {
        logger.warn('Failed to fetch popular Trakt lists', {
          label: 'RandomListManager',
          error: error instanceof Error ? error.message : String(error),
        });
      }

      // 2. Get trending lists
      try {
        const trendingLists = await traktClient.getTrendingLists(50);
        for (const list of trendingLists) {
          // API returns TraktListSummary directly
          if (list && list.privacy === 'public' && list.item_count > 10) {
            const url = `https://trakt.tv/users/${list.user.username}/lists/${list.ids.slug}`;
            if (!discoveredUrls.includes(url)) {
              discoveredUrls.push(url);
            }
          }
        }
        logger.debug(`Found ${trendingLists.length} trending Trakt lists`, {
          label: 'RandomListManager',
          newAdded: trendingLists.filter((list) => {
            return (
              list?.privacy === 'public' &&
              list?.item_count > 10 &&
              !discoveredUrls.includes(
                `https://trakt.tv/users/${list.user.username}/lists/${list.ids.slug}`
              )
            );
          }).length,
        });
      } catch (error) {
        logger.warn('Failed to fetch trending Trakt lists', {
          label: 'RandomListManager',
          error: error instanceof Error ? error.message : String(error),
        });
      }

      // 3. Get lists from known active users
      const popularUsernames = [
        'justin',
        'giladg',
        'sp1ti',
        'hdlists',
        'movistapp',
        'donxy',
      ];
      for (const username of popularUsernames) {
        try {
          const userLists = await traktClient.getUserLists(username, 20);
          for (const list of userLists) {
            if (list.privacy === 'public' && list.item_count > 10) {
              const url = `https://trakt.tv/users/${username}/lists/${list.ids.slug}`;
              if (!discoveredUrls.includes(url)) {
                discoveredUrls.push(url);
              }
            }
          }
        } catch (error) {
          logger.debug(`Failed to fetch lists for user ${username}`, {
            label: 'RandomListManager',
            username,
            error: error instanceof Error ? error.message : String(error),
          });
          // Continue with other users
        }
      }

      logger.info(`Discovered ${discoveredUrls.length} Trakt lists`, {
        label: 'RandomListManager',
        count: discoveredUrls.length,
      });

      return discoveredUrls;
    } catch (error) {
      logger.error('Failed to discover Trakt lists', {
        label: 'RandomListManager',
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * Discover TMDB collections using daily exports with quality pre-filtering
   * Strategy: Download daily collection IDs export, filter for quality, cache results
   */
  private static async discoverTmdbCollections(): Promise<string[]> {
    // Check if we have valid cached filtered collections
    const now = Date.now();
    if (this.tmdbFilteredCache && now < this.tmdbFilteredCache.nextRefresh) {
      logger.debug('Using cached filtered TMDB collections', {
        label: 'RandomListManager',
        cachedCount: this.tmdbFilteredCache.collections.length,
        cacheAge: Math.round(
          (now - this.tmdbFilteredCache.lastFiltered) / (1000 * 60 * 60 * 24)
        ),
      });

      return this.tmdbFilteredCache.collections.map(
        (c) => `https://www.themoviedb.org/collection/${c.id}`
      );
    }

    // Need to fetch and filter collections
    try {
      const axios = (await import('axios')).default;

      // TMDB exports publish ~7AM UTC daily. Use UTC dates and try yesterday first,
      // then day-before-yesterday to handle the pre-publication window.
      const formatTmdbDate = (daysAgo: number): string => {
        const d = new Date();
        d.setUTCDate(d.getUTCDate() - daysAgo);
        return `${String(d.getUTCMonth() + 1).padStart(2, '0')}_${String(
          d.getUTCDate()
        ).padStart(2, '0')}_${d.getUTCFullYear()}`;
      };

      // eslint-disable-next-line @typescript-eslint/consistent-type-imports
      let response: import('axios').AxiosResponse | undefined;
      let exportUrl = '';
      for (const daysAgo of [1, 2]) {
        const dateStr = formatTmdbDate(daysAgo);
        exportUrl = `http://files.tmdb.org/p/exports/collection_ids_${dateStr}.json.gz`;

        try {
          response = await axios.get(exportUrl, {
            headers: { 'Accept-Encoding': 'gzip' },
            responseType: 'stream',
            timeout: 30000,
          });
          break;
        } catch (fetchError) {
          if (daysAgo === 2) throw fetchError;
          logger.debug(
            `TMDB export for ${dateStr} not available, trying day before`,
            { label: 'RandomListManager' }
          );
        }
      }

      if (!response) throw new Error('Failed to fetch TMDB daily export');
      const tmdbResponse = response;

      logger.debug('Fetching TMDB collection IDs from daily export', {
        label: 'RandomListManager',
        url: exportUrl,
      });

      // Parse the JSONL format (one JSON object per line)
      const collections: { id: number; name: string }[] = [];
      const chunks: Buffer[] = [];

      tmdbResponse.data.on('data', (chunk: Buffer) => chunks.push(chunk));

      await new Promise((resolve, reject) => {
        tmdbResponse.data.on('end', () => resolve(undefined));
        tmdbResponse.data.on('error', reject);
      });

      const buffer = Buffer.concat(chunks);
      const zlib = await import('zlib');
      const decompressed = zlib.gunzipSync(buffer);
      const lines = decompressed.toString('utf8').trim().split('\n');

      for (const line of lines) {
        try {
          const collection = JSON.parse(line);
          if (collection.id && collection.name) {
            collections.push(collection);
          }
        } catch (parseError) {
          // Skip malformed lines
          continue;
        }
      }

      logger.info(
        `Loaded ${collections.length} collections from TMDB daily export`,
        {
          label: 'RandomListManager',
          totalCollections: collections.length,
        }
      );

      // Cache all collections (no pre-filtering - we'll pick random ones during sync)
      this.tmdbFilteredCache = {
        collections: collections,
        lastFiltered: now,
        nextRefresh: now + this.TMDB_FILTERED_CACHE_TTL,
      };

      logger.info(`TMDB collections cached for 30 days`, {
        label: 'RandomListManager',
        cachedCount: collections.length,
      });

      // Return URLs for all collections (random selection happens during validation)
      return collections.map(
        (c) => `https://www.themoviedb.org/collection/${c.id}`
      );
    } catch (error) {
      logger.error('Failed to discover TMDB collections from daily export', {
        label: 'RandomListManager',
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * Build a pool of TMDB collection URLs from the user's Plex library.
   * Samples library movies, looks up belongs_to_collection via TMDB API,
   * then verifies each collection has ≥2 matches in the full library.
   */
  private static async getTmdbCollectionsFromLibrary(
    libraryCache: LibraryItemsCache
  ): Promise<string[]> {
    const now = Date.now();
    if (
      this.tmdbLibraryCollectionsCache &&
      now < this.tmdbLibraryCollectionsCache.nextRefresh
    ) {
      return this.tmdbLibraryCollectionsCache.urls;
    }

    // Deduplicate concurrent callers
    if (this.tmdbLibraryBuildPromise) {
      return this.tmdbLibraryBuildPromise;
    }

    this.tmdbLibraryBuildPromise = this.buildTmdbCollectionsFromLibrary(
      libraryCache,
      now
    ).finally(() => {
      this.tmdbLibraryBuildPromise = null;
    });

    return this.tmdbLibraryBuildPromise;
  }

  private static async buildTmdbCollectionsFromLibrary(
    libraryCache: LibraryItemsCache,
    now: number
  ): Promise<string[]> {
    try {
      const { default: TmdbAPI } = await import('@server/api/themoviedb');
      const tmdbClient = new TmdbAPI();

      // Extract TMDB IDs from movie items only (skip TV — they lack belongs_to_collection)
      const movieTmdbIds = new Set<number>();
      for (const libraryKey of Object.keys(libraryCache)) {
        for (const item of libraryCache[libraryKey]) {
          if (!item.Guid || item.type !== 'movie') continue;
          for (const guid of item.Guid) {
            if (guid.id.startsWith('tmdb://')) {
              const id = parseInt(guid.id.replace('tmdb://', ''), 10);
              if (!isNaN(id)) movieTmdbIds.add(id);
            }
          }
        }
      }

      if (movieTmdbIds.size === 0) {
        this.cacheTmdbLibraryResult([], now);
        return [];
      }

      // Shuffle and sample up to 150 unique movies
      const shuffled = Array.from(movieTmdbIds);
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      const sample = shuffled.slice(0, 150);

      // Map each sampled movie to its collection ID (if any)
      const movieToCollection = new Map<number, number>();
      const results = await Promise.allSettled(
        sample.map((tmdbId) =>
          tmdbClient.getMovie({ movieId: tmdbId }).then((movie) => ({
            tmdbId,
            collection: movie.belongs_to_collection,
          }))
        )
      );

      const rejected = results.filter((r) => r.status === 'rejected').length;
      if (rejected > 0) {
        logger.warn(
          `TMDB library collection lookup: ${rejected}/${results.length} requests failed`,
          { label: 'RandomListManager' }
        );
      }

      for (const result of results) {
        if (result.status === 'fulfilled' && result.value.collection?.id) {
          movieToCollection.set(
            result.value.tmdbId,
            result.value.collection.id
          );
        }
      }

      // For each discovered collection, verify ≥2 movies exist in the full library
      const collectionIds = new Set(movieToCollection.values());
      const collectionMembers = new Map<number, number>();

      for (const collId of collectionIds) {
        collectionMembers.set(collId, 0);
      }

      // Fetch collection details to get all member movie IDs, then check against library
      const collectionResults = await Promise.allSettled(
        Array.from(collectionIds).map((collId) =>
          tmdbClient.getCollection({ collectionId: collId }).then((coll) => ({
            collId,
            parts: (coll.parts || [])
              .filter((p: { id?: number }) => p?.id)
              .map((p: { id?: number }) => p.id as number),
          }))
        )
      );

      const validCollectionIds: number[] = [];
      for (const result of collectionResults) {
        if (result.status !== 'fulfilled') continue;
        const { collId, parts } = result.value;
        const matchCount = parts.filter((id: number) =>
          movieTmdbIds.has(id)
        ).length;
        if (matchCount >= 2) {
          validCollectionIds.push(collId);
        }
      }

      const urls = validCollectionIds.map(
        (id) => `https://www.themoviedb.org/collection/${id}`
      );

      logger.info(
        `Built TMDB collection pool from library: ${urls.length} collections (${collectionIds.size} discovered, ${urls.length} with ≥2 Plex matches) from ${sample.length} sampled movies`,
        {
          label: 'RandomListManager',
          validCollections: urls.length,
          discoveredCollections: collectionIds.size,
          sampledMovies: sample.length,
          totalLibraryMovies: movieTmdbIds.size,
          failedLookups: rejected,
        }
      );

      this.cacheTmdbLibraryResult(urls, now);
      return urls;
    } catch (error) {
      logger.warn('Failed to build TMDB collections from library', {
        label: 'RandomListManager',
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private static cacheTmdbLibraryResult(urls: string[], now: number): void {
    this.tmdbLibraryCollectionsCache = {
      urls,
      lastBuilt: now,
      nextRefresh:
        now +
        (urls.length > 0
          ? this.TMDB_LIBRARY_CACHE_TTL
          : this.TMDB_LIBRARY_NEGATIVE_TTL),
    };
  }

  /**
   * Discover IMDb lists by scraping user lists page via ImdbAxiosClient (WAF-aware)
   * Strategy: Fetch paginated user lists page, parse __NEXT_DATA__ JSON or fall back to regex
   */
  private static async discoverImdbLists(
    targetMediaType?: 'movie' | 'tv'
  ): Promise<string[]> {
    const userId = 'ur23892615';
    const baseUrl = `https://www.imdb.com/user/${userId}/lists/`;

    const tvKeywords = [
      'tv',
      'television',
      'show',
      'shows',
      'series',
      'season',
      'seasons',
    ];

    try {
      const { ImdbAxiosClient } = await import(
        '@server/lib/collections/utils/ImdbAxiosClient'
      );
      const axiosInstance = await ImdbAxiosClient.getInstance();
      const discoveredUrls = new Set<string>();

      let page = 1;
      const maxPages = 10;

      logger.debug('Discovering IMDb lists via HTML scraping', {
        label: 'RandomListManager',
        userId,
        maxPages,
        targetMediaType,
      });

      while (page <= maxPages) {
        const pageUrl = page === 1 ? baseUrl : `${baseUrl}?page=${page}`;

        try {
          const response = await axiosInstance.get(pageUrl, { timeout: 20000 });
          const html = response.data;

          // Strategy 1: Parse __NEXT_DATA__ for structured list data
          const nextDataMatch = html.match(
            /<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s
          );

          let foundOnPage = 0;

          if (nextDataMatch) {
            try {
              const nextData = JSON.parse(nextDataMatch[1]);
              const listSearch =
                nextData?.props?.pageProps?.mainColumnData?.lists
                  ?.titleListItemSearch ??
                nextData?.props?.pageProps?.mainColumnData?.userListSearch;

              if (listSearch?.edges) {
                for (const edge of listSearch.edges) {
                  const node = edge.node ?? edge.listItem;
                  if (!node) continue;
                  const listId = node?.id ?? node?.listId;
                  if (!listId || !listId.startsWith('ls')) continue;

                  const rawName =
                    node?.name?.originalText ?? node?.listName ?? '';
                  const name = typeof rawName === 'string' ? rawName : '';
                  const url = `https://www.imdb.com/list/${listId}/`;

                  if (targetMediaType === 'tv') {
                    if (name.length === 0) continue;
                    const titleLower = name.toLowerCase();
                    if (
                      !tvKeywords.some((keyword) =>
                        titleLower.includes(keyword)
                      )
                    ) {
                      continue;
                    }
                  }

                  discoveredUrls.add(url);
                  foundOnPage++;
                }
              }
            } catch (parseError) {
              logger.debug(
                'Failed to parse __NEXT_DATA__ for IMDb lists page, trying regex fallback',
                {
                  label: 'RandomListManager',
                  page,
                  error:
                    parseError instanceof Error
                      ? parseError.message
                      : String(parseError),
                }
              );
            }
          }

          // Strategy 2: Regex fallback — scan raw HTML for list links
          if (foundOnPage === 0) {
            const listRegex = /href="\/list\/(ls\d+)\/?"/g;
            let match;
            while ((match = listRegex.exec(html)) !== null) {
              const url = `https://www.imdb.com/list/${match[1]}/`;
              discoveredUrls.add(url);
              foundOnPage++;
            }
          }

          if (foundOnPage === 0) {
            logger.debug(
              `No lists found on IMDb page ${page}, stopping pagination`,
              { label: 'RandomListManager' }
            );
            break;
          }

          page++;

          if (page <= maxPages) {
            await new Promise((resolve) => setTimeout(resolve, 500));
          }
        } catch (error) {
          logger.warn(`Failed to fetch IMDb lists page ${page}`, {
            label: 'RandomListManager',
            error: error instanceof Error ? error.message : String(error),
          });
          break;
        }
      }

      const result = Array.from(discoveredUrls);

      logger.info(
        `Discovered ${result.length} IMDb lists via HTML scraping (${
          page - 1
        } pages)`,
        {
          label: 'RandomListManager',
          count: result.length,
          pagesProcessed: page - 1,
          targetMediaType,
        }
      );

      return result;
    } catch (error) {
      logger.error('Failed to discover IMDb lists', {
        label: 'RandomListManager',
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * Discover Letterboxd lists from the "popular lists" pages.
   *
   * Paginated /page/N/ URLs are Cloudflare-challenged without a solver, so
   * they are only requested when a solver can fetch them: either the
   * "Use Cloudflare Solver for Letterboxd" toggle is on, or a FlareSolverr-
   * protocol solver is configured (discovery is a handful of requests, so
   * routing it through the solver is cheap even when list fetches stay on
   * plain HTTP). Otherwise only the popular root is fetched via plain HTTP.
   *
   * @param pages Pages to scrape (1 = root). Defaults to 3 random pages.
   */
  private static async discoverLetterboxdLists(
    pages?: number[]
  ): Promise<string[]> {
    try {
      const { getSettings } = await import('@server/lib/settings');
      const usePlainHttp = getSettings().main.letterboxdUsePlainHttp ?? true;
      const { CloudflareSolver } = await import(
        '@server/lib/collections/utils/CloudflareSolver'
      );
      const solverAvailable =
        !usePlainHttp ||
        (typeof CloudflareSolver.hasSolvers === 'function' &&
          CloudflareSolver.hasSolvers());

      const discoveredUrls = new Set<string>();
      const listUrlRegex = /href="(\/[^/]+\/list\/[^/]+\/)"[^>]*>/g;
      const collect = (html: string) => {
        const regex = new RegExp(listUrlRegex.source, 'g');
        let match;
        while ((match = regex.exec(html)) !== null) {
          discoveredUrls.add(`https://letterboxd.com${match[1]}`);
        }
      };
      const pageUrl = (p: number) =>
        p === 1
          ? 'https://letterboxd.com/lists/popular/'
          : `https://letterboxd.com/lists/popular/page/${p}/`;

      let scrapedPages: number[];

      if (!solverAvailable) {
        scrapedPages = [1];
        const { LetterboxdHttpClient } = await import(
          '@server/lib/collections/utils/LetterboxdHttpClient'
        );
        try {
          collect(await LetterboxdHttpClient.fetchPage(pageUrl(1)));
        } catch (error) {
          logger.debug(`Failed to fetch Letterboxd page ${pageUrl(1)}`, {
            label: 'RandomListManager',
            error: error instanceof Error ? error.message : String(error),
          });
        }
      } else {
        if (pages && pages.length > 0) {
          scrapedPages = pages;
        } else {
          const randomPages = new Set<number>();
          while (randomPages.size < 3) {
            randomPages.add(
              Math.floor(Math.random() * this.LETTERBOXD_POPULAR_PAGES) + 1
            );
          }
          scrapedPages = Array.from(randomPages);
        }

        logger.debug(
          `Scraping ${scrapedPages.length} Letterboxd discovery pages`,
          {
            label: 'RandomListManager',
            pages: scrapedPages,
          }
        );

        const htmlMap = await CloudflareSolver.fetchPagesBatch(
          scrapedPages.map(pageUrl),
          3
        );
        for (const [, html] of htmlMap) {
          collect(html);
        }
      }

      const result = Array.from(discoveredUrls);
      logger.info(
        `Discovered ${result.length} Letterboxd lists from ${
          scrapedPages.length
        } page${scrapedPages.length === 1 ? '' : 's'}`,
        {
          label: 'RandomListManager',
          count: result.length,
          pagesScraped: scrapedPages,
          viaSolver: solverAvailable,
        }
      );

      return result;
    } catch (error) {
      logger.error('Failed to discover Letterboxd lists', {
        label: 'RandomListManager',
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * Letterboxd random lists come from a persistent pool that grows over time
   * (`random-lists/letterboxd-pool.json`). Each growth step scrapes a few
   * popular-list pages that have not been scraped recently, so the pool
   * reaches thousands of lists without ever hammering Letterboxd in one go.
   */
  private static readonly LETTERBOXD_POPULAR_PAGES = 250;
  private static readonly LETTERBOXD_POOL_GROW_INTERVAL = 6 * 60 * 60 * 1000; // 6 hours
  private static readonly LETTERBOXD_POOL_PAGES_PER_GROW = 5;
  private static readonly LETTERBOXD_PAGE_RESCRAPE_AFTER =
    30 * 24 * 60 * 60 * 1000; // 30 days
  private static readonly LETTERBOXD_POOL_MAX = 10000;
  private static letterboxdPoolGrowth: Promise<string[]> | null = null;

  private static letterboxdPoolPath(): string | null {
    return this.configDir
      ? path.join(this.configDir, 'letterboxd-pool.json')
      : null;
  }

  private static readLetterboxdPool(): LetterboxdPool {
    const empty: LetterboxdPool = { urls: [], pages: {}, lastGrownAt: 0 };
    const file = this.letterboxdPoolPath();
    if (!file || !fs.existsSync(file)) return empty;
    try {
      const parsed = this.readJsonFile(file);
      return {
        urls: Array.isArray(parsed.urls)
          ? parsed.urls.filter((u: unknown) => typeof u === 'string')
          : [],
        pages:
          parsed.pages && typeof parsed.pages === 'object' ? parsed.pages : {},
        lastGrownAt:
          typeof parsed.lastGrownAt === 'number' ? parsed.lastGrownAt : 0,
        legacy:
          parsed.legacy &&
          Array.isArray(parsed.legacy.urls) &&
          typeof parsed.legacy.since === 'number'
            ? parsed.legacy
            : undefined,
      };
    } catch (error) {
      logger.warn('Failed to read Letterboxd pool, starting fresh', {
        label: 'RandomListManager',
        error: error instanceof Error ? error.message : String(error),
      });
      return empty;
    }
  }

  private static writeLetterboxdPool(pool: LetterboxdPool): void {
    const file = this.letterboxdPoolPath();
    if (!file) return;
    try {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(pool));
      fs.renameSync(tmp, file);
      this.jsonCache.delete(file);
    } catch (error) {
      logger.warn('Failed to persist Letterboxd pool', {
        label: 'RandomListManager',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Pick the next pages to scrape: the root if it is stale (it changes most
   * often), then random pages not scraped within the rescrape window.
   */
  private static pickLetterboxdPages(
    pool: LetterboxdPool,
    now: number
  ): number[] {
    const isStale = (p: number) =>
      now - (pool.pages[String(p)] ?? 0) > this.LETTERBOXD_PAGE_RESCRAPE_AFTER;
    const picked: number[] = [];
    if (now - (pool.pages['1'] ?? 0) > this.LETTERBOXD_POOL_GROW_INTERVAL) {
      picked.push(1);
    }
    const candidates: number[] = [];
    for (let p = 2; p <= this.LETTERBOXD_POPULAR_PAGES; p++) {
      if (isStale(p)) candidates.push(p);
    }
    while (
      picked.length < this.LETTERBOXD_POOL_PAGES_PER_GROW &&
      candidates.length > 0
    ) {
      const i = Math.floor(Math.random() * candidates.length);
      picked.push(candidates.splice(i, 1)[0]);
    }
    return picked;
  }

  private static async getLetterboxdPool(): Promise<string[]> {
    const pool = this.readLetterboxdPool();
    const now = Date.now();
    if (
      pool.urls.length > 0 &&
      pool.legacy &&
      now - pool.lastGrownAt < this.LETTERBOXD_POOL_GROW_INTERVAL
    ) {
      return pool.urls;
    }

    if (!this.letterboxdPoolGrowth) {
      this.letterboxdPoolGrowth = (async () => {
        let legacy = pool.legacy;
        if (!legacy) {
          const rootUrls = await this.discoverLetterboxdLists([1]);
          if (rootUrls.length > 0) {
            legacy = { urls: rootUrls, since: now };
            logger.info(
              `Marked ${rootUrls.length} Letterboxd lists from the old random pool as recently used`,
              { label: 'RandomListManager' }
            );
          }
        }
        const pages = this.pickLetterboxdPages(pool, now);
        const discovered =
          pages.length > 0 ? await this.discoverLetterboxdLists(pages) : [];

        const merged = new Set(pool.urls);
        for (const url of discovered) merged.add(url);
        let urls = Array.from(merged);
        if (urls.length > this.LETTERBOXD_POOL_MAX) {
          urls = urls.slice(urls.length - this.LETTERBOXD_POOL_MAX);
        }

        const updated: LetterboxdPool = {
          urls,
          pages: { ...pool.pages },
          lastGrownAt: now,
          legacy,
        };
        if (discovered.length > 0) {
          for (const p of pages) updated.pages[String(p)] = now;
        }
        // On failure keep lastGrownAt unchanged unless we have a pool to
        // serve, so an empty pool retries on the next sync
        if (discovered.length > 0 || pool.urls.length > 0 || legacy) {
          this.writeLetterboxdPool(updated);
        }

        logger.info(
          `Letterboxd random pool: ${urls.length} lists (+${
            urls.length - pool.urls.length
          } new)`,
          {
            label: 'RandomListManager',
            pagesScraped: pages,
            poolSize: urls.length,
          }
        );
        return urls;
      })().finally(() => {
        this.letterboxdPoolGrowth = null;
      });
    }
    return this.letterboxdPoolGrowth;
  }

  // MDBList pool: grown from the top lists and rotating keyword searches
  private static readonly MDBLIST_POOL_GROW_INTERVAL = 6 * 60 * 60 * 1000; // 6 hours
  private static readonly MDBLIST_QUERIES_PER_GROW = 4;
  private static readonly MDBLIST_QUERY_RERUN_AFTER = 30 * 24 * 60 * 60 * 1000; // 30 days
  private static readonly MDBLIST_POOL_MAX = 10000;
  private static readonly MDBLIST_MIN_ITEMS = 15;
  private static readonly MDBLIST_MAX_ITEMS = 2000;
  // Personal or automation lists rather than curated ones
  private static readonly MDBLIST_JUNK_NAME =
    /\b(watch ?list|watched|to[- ]?watch|seen|my list|my movies|my shows|plex|radarr|sonarr|kometa|requests?|downloaded|library|test)\b/i;
  private static readonly MDBLIST_SEED_QUERIES = [
    'best',
    'top rated',
    'must watch',
    'hidden gems',
    'underrated',
    'cult',
    'classic',
    'award',
    'emmy',
    'oscar',
    'drama',
    'comedy',
    'sitcom',
    'thriller',
    'crime',
    'true crime',
    'mystery',
    'horror',
    'sci-fi',
    'fantasy',
    'romance',
    'animation',
    'anime',
    'documentary',
    'docuseries',
    'miniseries',
    'limited series',
    'war',
    'western',
    'family',
    'feel good',
    'cozy',
    'christmas',
    'halloween',
    'mind bending',
    'dystopian',
    'space',
    'heist',
    'coming of age',
    'british',
    'korean',
    'japanese',
    'nordic',
    'french',
    'spanish',
    'prestige',
    'slow burn',
    'binge',
    'a24',
    'criterion',
    'series',
    'shows',
  ];
  private static mdblistPoolGrowth: Promise<MdblistPoolEntry[]> | null = null;

  private static mdblistPoolPath(): string | null {
    return this.configDir
      ? path.join(this.configDir, 'mdblist-pool.json')
      : null;
  }

  private static readMdblistPool(): MdblistPool {
    const empty: MdblistPool = { lists: [], queries: {}, lastGrownAt: 0 };
    const file = this.mdblistPoolPath();
    if (!file || !fs.existsSync(file)) return empty;
    try {
      const parsed = this.readJsonFile(file);
      return {
        lists: Array.isArray(parsed.lists)
          ? parsed.lists.filter(
              (l: Partial<MdblistPoolEntry>) =>
                l &&
                typeof l.url === 'string' &&
                (l.mediatype === 'movie' || l.mediatype === 'show')
            )
          : [],
        queries:
          parsed.queries && typeof parsed.queries === 'object'
            ? parsed.queries
            : {},
        lastGrownAt:
          typeof parsed.lastGrownAt === 'number' ? parsed.lastGrownAt : 0,
      };
    } catch (error) {
      logger.warn('Failed to read MDBList pool, starting fresh', {
        label: 'RandomListManager',
        error: error instanceof Error ? error.message : String(error),
      });
      return empty;
    }
  }

  private static writeMdblistPool(pool: MdblistPool): void {
    const file = this.mdblistPoolPath();
    if (!file) return;
    try {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(pool));
      fs.renameSync(tmp, file);
      this.jsonCache.delete(file);
    } catch (error) {
      logger.warn('Failed to persist MDBList pool', {
        label: 'RandomListManager',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private static toMdblistPoolEntry(
    summary: {
      user_name?: string;
      slug?: string;
      name?: string;
      mediatype?: string;
      items?: number;
      likes?: number;
      private?: boolean;
    },
    // A theme search like "best of" or "world cinema" keeps such lists
    theme?: string
  ): MdblistPoolEntry | null {
    if (!summary || summary.private || !summary.user_name || !summary.slug) {
      return null;
    }
    if (summary.mediatype !== 'movie' && summary.mediatype !== 'show') {
      return null;
    }
    const items = Number(summary.items) || 0;
    if (items < this.MDBLIST_MIN_ITEMS || items > this.MDBLIST_MAX_ITEMS) {
      return null;
    }
    const name = (summary.name || '').trim();
    if (
      !name ||
      this.MDBLIST_JUNK_NAME.test(name) ||
      isChartListTitle(name, !!theme && themeAllowsRanking(theme)) ||
      !isAllowedListTitle(name, !!theme && themeAllowsCountry(theme))
    ) {
      return null;
    }
    return {
      url: `https://mdblist.com/lists/${summary.user_name}/${summary.slug}`,
      name,
      mediatype: summary.mediatype,
      items,
      likes: Number(summary.likes) || 0,
    };
  }

  /**
   * Pick seed searches not run within the rerun window, at random
   */
  private static pickMdblistQueries(pool: MdblistPool, now: number): string[] {
    const stale = this.MDBLIST_SEED_QUERIES.filter(
      (q) => now - (pool.queries[q] ?? 0) > this.MDBLIST_QUERY_RERUN_AFTER
    );
    const picked: string[] = [];
    while (picked.length < this.MDBLIST_QUERIES_PER_GROW && stale.length > 0) {
      const i = Math.floor(Math.random() * stale.length);
      picked.push(stale.splice(i, 1)[0]);
    }
    return picked;
  }

  private static async getMdblistPool(): Promise<MdblistPoolEntry[]> {
    const pool = this.readMdblistPool();
    const now = Date.now();
    if (
      pool.lists.length > 0 &&
      now - pool.lastGrownAt < this.MDBLIST_POOL_GROW_INTERVAL
    ) {
      return pool.lists;
    }

    if (!this.mdblistPoolGrowth) {
      this.mdblistPoolGrowth = (async () => {
        const { getSettings } = await import('@server/lib/settings');
        const apiKey = getSettings().mdblist?.apiKey;
        if (!apiKey) {
          logger.warn('MDBList API key not configured, no random lists', {
            label: 'RandomListManager',
          });
          return pool.lists;
        }
        const { default: MDBListAPI } = await import('@server/api/mdblist');
        const client = new MDBListAPI(apiKey);

        const found: MdblistPoolEntry[] = [];
        const ranQueries: string[] = [];
        const collect = (summaries: unknown) => {
          if (!Array.isArray(summaries)) return;
          for (const s of summaries) {
            const entry = this.toMdblistPoolEntry(s);
            if (entry) found.push(entry);
          }
        };

        try {
          collect(await client.getTopLists());
        } catch {
          // logged by the API client
        }
        for (const query of this.pickMdblistQueries(pool, now)) {
          try {
            collect(await client.searchLists(query));
            ranQueries.push(query);
          } catch {
            // logged by the API client
          }
        }

        const byUrl = new Map<string, MdblistPoolEntry>();
        for (const l of pool.lists) byUrl.set(normalizeListUrl(l.url), l);
        for (const l of found) byUrl.set(normalizeListUrl(l.url), l);
        let lists = Array.from(byUrl.values());
        if (lists.length > this.MDBLIST_POOL_MAX) {
          lists = lists.slice(lists.length - this.MDBLIST_POOL_MAX);
        }

        const updated: MdblistPool = {
          lists,
          queries: { ...pool.queries },
          lastGrownAt: now,
        };
        for (const q of ranQueries) updated.queries[q] = now;
        // On total failure keep lastGrownAt unchanged unless we have a pool
        // to serve, so an empty pool retries on the next sync
        if (found.length > 0 || pool.lists.length > 0) {
          this.writeMdblistPool(updated);
        }

        const count = (t: 'movie' | 'show') =>
          lists.filter((l) => l.mediatype === t).length;
        logger.info(
          `MDBList random pool: ${lists.length} lists (+${
            lists.length - pool.lists.length
          } new; ${count('movie')} movie, ${count('show')} show)`,
          {
            label: 'RandomListManager',
            queries: ranQueries,
            poolSize: lists.length,
          }
        );
        return lists;
      })().finally(() => {
        this.mdblistPoolGrowth = null;
      });
    }
    return this.mdblistPoolGrowth;
  }

  /**
   * Validate an MDBList list: it must hold the target media type and at least
   * 4 titles that are already in the Plex library
   */
  private static async validateMdblistUrl(
    url: string,
    targetMediaType: 'movie' | 'tv',
    libraryCache?: LibraryItemsCache
  ): Promise<boolean> {
    try {
      let items: { id: number; tvdb_id?: number | null; imdb_id?: string }[];
      const tmdbList = url.match(TMDB_LIST)?.[1];
      if (tmdbList) {
        // A custom TMDB list: its first pages are enough to check
        const { default: TmdbAPI } = await import('@server/api/themoviedb');
        const tmdb = new TmdbAPI();
        items = [];
        for (let page = 1; page <= 3; page++) {
          const data = await tmdb.getList({ listId: tmdbList, page });
          if (!data.items?.length) break;
          for (const item of data.items) {
            const type =
              item.media_type === 'movie' || item.media_type === 'tv'
                ? item.media_type
                : item.title
                ? 'movie'
                : 'tv';
            if (type === targetMediaType) items.push({ id: item.id });
          }
          if (page >= (data.total_pages ?? 1)) break;
        }
      } else {
        const { getSettings } = await import('@server/lib/settings');
        const apiKey = getSettings().mdblist?.apiKey;
        if (!apiKey) return false;
        const { default: MDBListAPI } = await import('@server/api/mdblist');
        const client = new MDBListAPI(apiKey);
        const data = await client.getCustomList(url, { limit: 500 });
        items = (targetMediaType === 'tv' ? data.shows : data.movies) ?? [];
      }
      this.drawSourceErrors = 0;
      if (items.length === 0) return false;
      if (!libraryCache) return true;

      const tmdbIds = new Set<number>();
      const tvdbIds = new Set<number>();
      const imdbIds = new Set<string>();
      for (const libraryKey in libraryCache) {
        for (const item of libraryCache[libraryKey]) {
          for (const guid of item.Guid ?? []) {
            if (guid.id.startsWith('tmdb://')) {
              const id = parseInt(guid.id.slice(7), 10);
              if (!isNaN(id)) tmdbIds.add(id);
            } else if (guid.id.startsWith('tvdb://')) {
              const id = parseInt(guid.id.slice(7), 10);
              if (!isNaN(id)) tvdbIds.add(id);
            } else if (guid.id.startsWith('imdb://')) {
              imdbIds.add(guid.id.slice(7));
            }
          }
        }
      }

      let matches = 0;
      for (const item of items) {
        if (
          tmdbIds.has(item.id) ||
          (item.tvdb_id && tvdbIds.has(item.tvdb_id)) ||
          (item.imdb_id && imdbIds.has(item.imdb_id))
        ) {
          matches++;
          if (matches >= 4) return true;
        }
      }
      return false;
    } catch (error) {
      logger.debug(`MDBList validation failed for ${url}`, {
        label: 'RandomListManager',
        error: error instanceof Error ? error.message : String(error),
      });
      this.noteCheckError(error);
      return false;
    }
  }

  // Themed pools: Letterboxd tag pages (movies), MDBList search (both)
  private static readonly THEME_TTL = 7 * 24 * 60 * 60 * 1000; // 7 days
  /** Pools older than this are fetched again (shorter while preparing) */
  private static themeMaxAge = RandomListManager.THEME_TTL;
  private static readonly LETTERBOXD_TAG_PAGES = 3;
  // Diaries, yearly logs and rankings carry tags but are not themed picks
  private static readonly THEME_JUNK_SLUG =
    /(^|-)(diary|log|logged|watched|ranked|ranking|rankings|rewatch(es)?|challenge|tier-list)(-|$)|(^|-)(19|20)\d\d(-|$)/;
  private static themeGrowth = new Map<string, Promise<string[]>>();

  private static themeCachePath(sourceType: string): string | null {
    return this.configDir
      ? path.join(this.configDir, `${sourceType}-themes.json`)
      : null;
  }

  private static readThemeCache(
    sourceType: string
  ): Record<string, { at: number; urls: string[] }> {
    const file = this.themeCachePath(sourceType);
    if (!file || !fs.existsSync(file)) return {};
    try {
      const parsed = this.readJsonFile(file);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private static writeThemeCache(
    sourceType: string,
    cache: Record<string, { at: number; urls: string[] }>
  ): void {
    const file = this.themeCachePath(sourceType);
    if (!file) return;
    try {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cache));
      fs.renameSync(tmp, file);
      this.jsonCache.delete(file);
    } catch (error) {
      logger.warn(`Failed to persist ${sourceType} theme cache`, {
        label: 'RandomListManager',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Lists for a theme ("cozy, christmas"): the union over its tags, each tag
   * cached for a week. Movies come from Letterboxd tag pages, shows (and
   * movies) from MDBList search.
   */
  /**
   * Lists already found for these theme tags (cache only, no network), with
   * a readable title, for the Program page
   */
  public static getFoundThemeLists(
    sourceType: 'letterboxd' | 'mdblist',
    tags: string[],
    targetMediaType?: 'movie' | 'tv'
  ): { url: string; title: string; tag: string; tags: string[] }[] {
    const cache = this.readThemeCache(sourceType);
    const library = this.readListLibrary();
    const names = new Map(
      sourceType === 'mdblist'
        ? this.readMdblistPool().lists.map((l) => [normalizeListUrl(l.url), l])
        : []
    );
    const wanted = targetMediaType === 'tv' ? 'show' : 'movie';
    const seen = new Set<string>();
    const result: {
      url: string;
      title: string;
      tag: string;
      tags: string[];
    }[] = [];
    // Re-tagged lists first, under their new tags
    for (const item of this.libraryListsForTags(
      sourceType,
      tags,
      targetMediaType
    )) {
      seen.add(normalizeListUrl(item.url));
      result.push(item);
    }
    for (const tag of tags) {
      for (const url of this.cachedTagUrls(cache, tag)) {
        const key = normalizeListUrl(url);
        if (seen.has(key)) continue;
        seen.add(key);
        const own = library[key];
        if (own?.blocked || own?.tags?.length) continue;
        const entry = names.get(key);
        if (sourceType === 'mdblist') {
          if (!entry) continue;
          if (targetMediaType && entry.mediatype !== wanted) continue;
        }
        const slug = url.replace(/\/+$/, '').split('/').pop() ?? url;
        result.push({
          url,
          title:
            entry?.name ??
            slug.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()),
          tag,
          tags: [tag],
        });
      }
    }
    return result;
  }

  /** Every known tag with the number of lists in its pool */
  public static getTagOverview(): { tag: string; count: number }[] {
    const tags = new Set<string>();
    for (const src of ['letterboxd', 'mdblist'] as const) {
      for (const tag of Object.keys(this.readThemeCache(src))) tags.add(tag);
    }
    for (const e of Object.values(this.readListLibrary())) {
      for (const tag of e.tags ?? []) tags.add(tag);
    }
    return Array.from(tags)
      .map((tag) => ({ tag, count: this.getTagLists(tag).length }))
      .sort((a, b) => a.tag.localeCompare(b.tag));
  }

  /** The lists in one tag's pool, from both sources */
  public static getTagLists(tag: string): {
    url: string;
    title: string;
    tag: string;
    tags: string[];
    source: 'letterboxd' | 'mdblist';
    mediatype?: 'movie' | 'show';
  }[] {
    const pool = new Map(
      this.readMdblistPool().lists.map((l) => [
        normalizeListUrl(l.url),
        l.mediatype,
      ])
    );
    const library = this.readListLibrary();
    return [
      ...this.getFoundThemeLists('letterboxd', [tag]).map((l) => ({
        ...l,
        source: 'letterboxd' as const,
        mediatype: 'movie' as const,
      })),
      ...this.getFoundThemeLists('mdblist', [tag]).map((l) => {
        const key = normalizeListUrl(l.url);
        return {
          ...l,
          source: 'mdblist' as const,
          mediatype: library[key]?.mediatype ?? pool.get(key),
        };
      }),
    ];
  }

  /** Look up lists for a tag now (Letterboxd tag pages, MDBList search) */
  public static async fetchTag(tag: string): Promise<number> {
    await Promise.all([
      this.getThemeTagUrls('letterboxd', tag),
      this.getThemeTagUrls('mdblist', tag),
    ]);
    return this.getTagLists(tag).length;
  }

  /** Cached lists of a tag; "a+b" keeps the lists found under both */
  private static cachedTagUrls(
    cache: Record<string, { urls: string[] }>,
    tag: string
  ): string[] {
    const parts = tag.split('+');
    if (parts.length === 1) return cache[tag]?.urls ?? [];
    return this.intersectUrls(parts.map((p) => cache[p]?.urls ?? []));
  }

  private static intersectUrls(lists: string[][]): string[] {
    const [first = [], ...rest] = lists;
    const others = rest.map((l) => new Set(l.map(normalizeListUrl)));
    return first.filter((url) =>
      others.every((set) => set.has(normalizeListUrl(url)))
    );
  }

  private static listLibraryPath(): string | null {
    return this.configDir
      ? path.join(this.configDir, 'list-library.json')
      : null;
  }

  /** Lists the user re-tagged or blocked, keyed by normalized URL */
  public static readListLibrary(): Record<string, ListLibraryEntry> {
    const file = this.listLibraryPath();
    if (!file || !fs.existsSync(file)) return {};
    try {
      const parsed = this.readJsonFile(file);
      return parsed?.lists && typeof parsed.lists === 'object'
        ? parsed.lists
        : {};
    } catch {
      return {};
    }
  }

  private static writeListLibrary(lists: Record<string, ListLibraryEntry>) {
    const file = this.listLibraryPath();
    if (!file) return;
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ lists }, null, 2));
    fs.renameSync(tmp, file);
    this.jsonCache.delete(file);
  }

  /**
   * Re-tag or block a list for every row. Tags move it into the themes with
   * those tags (and out of the theme it was found under); empty tags and
   * blocked=false forget it.
   */
  public static async updateListLibrary(
    url: string,
    patch: {
      title?: string;
      tags?: string[];
      blocked?: boolean;
      mediatype?: 'movie' | 'show';
      when?: string;
    }
  ): Promise<ListLibraryEntry | null> {
    const { themeTags } = await import(
      '@server/lib/collections/program/schedule'
    );
    const lists = this.readListLibrary();
    const key = normalizeListUrl(url);
    const entry: ListLibraryEntry = { ...(lists[key] ?? {}), url };
    if (patch.title !== undefined)
      entry.title = patch.title.trim() || undefined;
    if (patch.tags !== undefined) entry.tags = themeTags(patch.tags.join(','));
    if (patch.blocked !== undefined) entry.blocked = patch.blocked || undefined;
    if (patch.mediatype) entry.mediatype = patch.mediatype;
    if (patch.when !== undefined)
      entry.when = patch.when.trim().toLowerCase() || undefined;
    if (!entry.mediatype && url.includes('mdblist.com')) {
      entry.mediatype = this.readMdblistPool().lists.find(
        (l) => normalizeListUrl(l.url) === key
      )?.mediatype;
    }
    if (!entry.title && url.includes('mdblist.com')) {
      entry.title = this.readMdblistPool().lists.find(
        (l) => normalizeListUrl(l.url) === key
      )?.name;
    }
    if (!entry.blocked && !entry.tags?.length && !entry.when) {
      delete lists[key];
      this.writeListLibrary(lists);
      return null;
    }
    lists[key] = entry;
    this.writeListLibrary(lists);
    return entry;
  }

  private static blockedListKeys(): string[] {
    return Object.entries(this.readListLibrary())
      .filter(([, e]) => e.blocked)
      .map(([key]) => key);
  }

  /** Re-tagged lists of this source whose tags meet the theme tags */
  private static libraryListsForTags(
    sourceType: 'letterboxd' | 'mdblist',
    tags: string[],
    targetMediaType?: 'movie' | 'tv'
  ): { url: string; title: string; tag: string; tags: string[] }[] {
    const host = sourceType === 'mdblist' ? 'mdblist.com' : 'letterboxd.com';
    const media = targetMediaType === 'tv' ? 'show' : 'movie';
    const result: {
      url: string;
      title: string;
      tag: string;
      tags: string[];
    }[] = [];
    for (const e of Object.values(this.readListLibrary())) {
      if (e.blocked || !e.url.includes(host)) continue;
      const own = new Set(
        (e.tags ?? []).flatMap((t) => t.split('+')).filter(Boolean)
      );
      const hit = tags.find((t) => t.split('+').every((part) => own.has(part)));
      if (!hit) continue;
      if (targetMediaType && e.mediatype && e.mediatype !== media) continue;
      if (sourceType === 'letterboxd' && targetMediaType === 'tv') continue;
      const slug = e.url.replace(/\/+$/, '').split('/').pop() ?? e.url;
      result.push({
        url: e.url,
        title:
          e.title ??
          slug.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()),
        tag: hit,
        tags: e.tags ?? [],
      });
    }
    return result;
  }

  /** Search lists by keyword: MDBList search, Letterboxd tag pages */
  public static async searchLists(
    sourceType: 'letterboxd' | 'mdblist',
    query: string,
    targetMediaType?: 'movie' | 'tv'
  ): Promise<{ url: string; title: string; mediatype: 'movie' | 'show' }[]> {
    const q = query.trim();
    if (!q) return [];
    const blocked = new Set(this.blockedListKeys());
    if (sourceType === 'letterboxd') {
      const tag = q
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const urls = await this.fetchLetterboxdTagLists(tag, 1);
      return urls
        .filter((url) => !blocked.has(normalizeListUrl(url)))
        .map((url) => {
          const slug = url.replace(/\/+$/, '').split('/').pop() ?? url;
          return {
            url,
            title: slug
              .replace(/-/g, ' ')
              .replace(/^./, (c) => c.toUpperCase()),
            mediatype: 'movie' as const,
          };
        });
    }
    const { getSettings } = await import('@server/lib/settings');
    const apiKey = getSettings().mdblist?.apiKey;
    if (!apiKey) return [];
    const { default: MDBListAPI } = await import('@server/api/mdblist');
    const found = await new MDBListAPI(apiKey).searchLists(q);
    const entries = (Array.isArray(found) ? found : [])
      .map((s) => this.toMdblistPoolEntry(s))
      .filter((e): e is MdblistPoolEntry => e !== null);
    const pool = this.readMdblistPool();
    const byUrl = new Map(pool.lists.map((l) => [normalizeListUrl(l.url), l]));
    for (const e of entries) byUrl.set(normalizeListUrl(e.url), e);
    this.writeMdblistPool({ ...pool, lists: Array.from(byUrl.values()) });
    const media = targetMediaType === 'tv' ? 'show' : 'movie';
    return entries
      .filter((e) => !targetMediaType || e.mediatype === media)
      .filter((e) => !blocked.has(normalizeListUrl(e.url)))
      .sort((a, b) => b.likes - a.likes)
      .map((e) => ({ url: e.url, title: e.name, mediatype: e.mediatype }));
  }

  private static async getThemedUrls(
    sourceType: RandomListSource,
    theme: string,
    targetMediaType?: 'movie' | 'tv'
  ): Promise<string[]> {
    if (sourceType !== 'letterboxd' && sourceType !== 'mdblist') return [];
    if (sourceType === 'letterboxd' && targetMediaType === 'tv') return [];
    const { themeTags } = await import(
      '@server/lib/collections/program/schedule'
    );
    const tags = themeTags(theme);
    const urls = new Set<string>();
    for (const tag of tags) {
      for (const url of await this.getThemeTagUrls(sourceType, tag)) {
        urls.add(url);
      }
    }
    // Lists the user re-tagged leave the theme they were found under
    const library = this.readListLibrary();
    let result = Array.from(urls).filter((url) => {
      const own = library[normalizeListUrl(url)];
      return !own?.blocked && !own?.tags?.length;
    });
    const retagged = this.libraryListsForTags(
      sourceType,
      tags,
      targetMediaType
    ).map((l) => l.url);
    if (sourceType === 'mdblist') {
      const wanted = targetMediaType === 'tv' ? 'show' : 'movie';
      const known = new Map(
        this.readMdblistPool().lists.map((l) => [normalizeListUrl(l.url), l])
      );
      result = result.filter((url) => {
        const entry = known.get(normalizeListUrl(url));
        if (!entry || (targetMediaType && entry.mediatype !== wanted)) {
          return false;
        }
        // Some lists are tagged with the wrong media type on MDBList
        const name = entry.name.toLowerCase();
        if (targetMediaType === 'tv' && /\b(movies?|films?)\b/.test(name)) {
          return false;
        }
        if (
          targetMediaType === 'movie' &&
          /\b(shows?|series|tv|sitcoms?)\b/.test(name)
        ) {
          return false;
        }
        return true;
      });
    }
    return [...retagged, ...result];
  }

  private static async getThemeTagUrls(
    sourceType: 'letterboxd' | 'mdblist',
    tag: string
  ): Promise<string[]> {
    if (tag.includes('+')) {
      const pools = await Promise.all(
        tag.split('+').map((part) => this.getThemeTagUrls(sourceType, part))
      );
      return this.intersectUrls(pools);
    }
    const cached = this.readThemeCache(sourceType)[tag];
    if (cached && Date.now() - cached.at < this.themeMaxAge) return cached.urls;

    const key = `${sourceType}:${tag}`;
    let pending = this.themeGrowth.get(key);
    if (!pending) {
      pending = (async () => {
        const urls =
          sourceType === 'letterboxd'
            ? await this.fetchLetterboxdTagLists(tag)
            : await this.fetchMdblistThemeLists(tag);
        if (urls.length > 0 || !cached) {
          const cache = this.readThemeCache(sourceType);
          cache[tag] = { at: Date.now(), urls };
          this.writeThemeCache(sourceType, cache);
        }
        logger.info(`Theme "${tag}": ${urls.length} ${sourceType} lists`, {
          label: 'RandomListManager',
          sourceType,
          tag,
        });
        return urls.length > 0 ? urls : cached?.urls ?? [];
      })().finally(() => this.themeGrowth.delete(key));
      this.themeGrowth.set(key, pending);
    }
    return pending;
  }

  private static async fetchLetterboxdTagLists(
    tag: string,
    pageCount = this.LETTERBOXD_TAG_PAGES
  ): Promise<string[]> {
    try {
      const { getSettings } = await import('@server/lib/settings');
      const usePlainHttp = getSettings().main.letterboxdUsePlainHttp ?? true;
      const { CloudflareSolver } = await import(
        '@server/lib/collections/utils/CloudflareSolver'
      );
      const solverAvailable =
        !usePlainHttp ||
        (typeof CloudflareSolver.hasSolvers === 'function' &&
          CloudflareSolver.hasSolvers());
      const base = `https://letterboxd.com/tag/${encodeURIComponent(
        tag
      )}/lists/by/popular/`;
      const pages = solverAvailable
        ? Array.from({ length: pageCount }, (_, i) =>
            i === 0 ? base : `${base}page/${i + 1}/`
          )
        : [base];

      const htmls: string[] = [];
      if (solverAvailable) {
        const map = await CloudflareSolver.fetchPagesBatch(pages, 3);
        for (const [, html] of map) htmls.push(html);
      } else {
        const { LetterboxdHttpClient } = await import(
          '@server/lib/collections/utils/LetterboxdHttpClient'
        );
        htmls.push(await LetterboxdHttpClient.fetchPage(base));
      }

      const urls = new Set<string>();
      for (const html of htmls) {
        const regex = /href="(\/[^/]+\/list\/([^/]+)\/)"[^>]*>/g;
        let match;
        while ((match = regex.exec(html)) !== null) {
          const slug = match[2];
          if (this.THEME_JUNK_SLUG.test(slug)) continue;
          const words = slug.replace(/-/g, ' ');
          if (
            !isAllowedListTitle(words, themeAllowsCountry(tag)) ||
            isChartListTitle(words, themeAllowsRanking(tag))
          )
            continue;
          urls.add(`https://letterboxd.com${match[1]}`);
        }
      }
      return Array.from(urls);
    } catch (error) {
      logger.warn(`Failed to fetch Letterboxd lists for tag "${tag}"`, {
        label: 'RandomListManager',
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private static async fetchMdblistThemeLists(tag: string): Promise<string[]> {
    try {
      const { getSettings } = await import('@server/lib/settings');
      const apiKey = getSettings().mdblist?.apiKey;
      if (!apiKey) return [];
      const { default: MDBListAPI } = await import('@server/api/mdblist');
      const found = await new MDBListAPI(apiKey).searchLists(
        tag.replace(/-/g, ' ')
      );
      const entries = (Array.isArray(found) ? found : [])
        .map((s) => this.toMdblistPoolEntry(s, tag))
        .filter((e): e is MdblistPoolEntry => e !== null);

      // Keep them in the general pool too, for titles and later random picks
      const pool = this.readMdblistPool();
      const byUrl = new Map(
        pool.lists.map((l) => [normalizeListUrl(l.url), l])
      );
      for (const e of entries) byUrl.set(normalizeListUrl(e.url), e);
      this.writeMdblistPool({ ...pool, lists: Array.from(byUrl.values()) });

      return entries.map((e) => e.url);
    } catch (error) {
      logger.warn(`Failed to search MDBList lists for "${tag}"`, {
        label: 'RandomListManager',
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * Read and parse config file for a source type
   */
  private static readConfig(sourceType: RandomListSource): {
    enabled: boolean;
    urls: string[];
    excludes: string[];
  } {
    const now = Date.now();
    const cached = this.cache.get(sourceType);

    // Return cached result if still valid
    if (cached && now - cached.lastRead < this.CACHE_TTL) {
      return {
        enabled: cached.enabled,
        urls: cached.urls,
        excludes: cached.excludes,
      };
    }

    const configPath = path.join(this.configDir, `${sourceType}.txt`);

    // Return disabled state if file doesn't exist
    if (!fs.existsSync(configPath)) {
      logger.warn(`Random list config file not found: ${configPath}`, {
        label: 'RandomListManager',
        sourceType,
      });

      const result = { enabled: false, urls: [], excludes: [] };
      this.cache.set(sourceType, { ...result, lastRead: now });
      return result;
    }

    try {
      const content = fs.readFileSync(configPath, 'utf-8');
      const config = this.parseConfig(content);

      logger.debug(`Loaded random list config for ${sourceType}`, {
        label: 'RandomListManager',
        sourceType,
        enabled: config.enabled,
        urlCount: config.urls.length,
      });

      // Cache the result
      this.cache.set(sourceType, { ...config, lastRead: now });

      return config;
    } catch (error) {
      logger.error(
        `Failed to read random list config for ${sourceType}: ${error}`,
        {
          label: 'RandomListManager',
          sourceType,
          error: error instanceof Error ? error.message : String(error),
        }
      );

      const result = { enabled: false, urls: [], excludes: [] };
      this.cache.set(sourceType, { ...result, lastRead: now });
      return result;
    }
  }

  /**
   * Parse config file content
   * Expected format:
   * enabled=true
   * # Comment
   * https://example.com/list1
   * https://example.com/list2
   */
  private static parseConfig(content: string): {
    enabled: boolean;
    urls: string[];
    excludes: string[];
  } {
    const lines = content.split('\n').map((line) => line.trim());

    let enabled = false;
    const urls: string[] = [];
    const excludes: string[] = [];

    for (const line of lines) {
      // Skip empty lines and comments
      if (!line || line.startsWith('#')) {
        continue;
      }

      // Parse enabled flag
      if (line.startsWith('enabled=')) {
        const value = line.substring('enabled='.length).toLowerCase();
        enabled = value === 'true';
        continue;
      }

      const exclude = line.match(/^exclude\s*=\s*(\S+)/i);
      if (exclude) {
        excludes.push(exclude[1]);
        continue;
      }

      // Parse URLs - basic validation
      if (line.startsWith('http://') || line.startsWith('https://')) {
        urls.push(line);
      }
    }

    return { enabled, urls, excludes };
  }

  /**
   * Clear cache for a specific source type or all cache
   */
  public static clearCache(sourceType?: RandomListSource): void {
    if (sourceType) {
      this.cache.delete(sourceType);
    } else {
      this.cache.clear();
    }

    logger.debug('Cleared random list cache', {
      label: 'RandomListManager',
      sourceType: sourceType || 'all',
    });
  }

  /**
   * Get cache statistics for debugging
   */
  public static getCacheStats(): Record<
    string,
    {
      enabled: boolean;
      urls: string[];
      lastUpdated: Date;
    }
  > {
    const stats: Record<
      string,
      {
        enabled: boolean;
        urls: string[];
        lastUpdated: Date;
      }
    > = {};

    for (const [sourceType, cached] of this.cache.entries()) {
      stats[sourceType] = {
        enabled: cached.enabled,
        urls: cached.urls,
        lastUpdated: new Date(cached.lastRead),
      };
    }

    return stats;
  }

  /**
   * Validate that a URL contains enough items of the target media type
   */
  private static async validateUrlForMediaType(
    url: string,
    sourceType: RandomListSource,
    targetMediaType: 'movie' | 'tv',
    maxItems: number,
    libraryCache?: LibraryItemsCache
  ): Promise<boolean> {
    try {
      // Quick validation by analyzing URL patterns and making lightweight requests
      // We don't want to do full list processing here, just check media type compatibility

      switch (sourceType) {
        case 'trakt':
          return await this.validateTraktUrl(
            url,
            targetMediaType,
            maxItems,
            libraryCache
          );
        case 'tmdb':
          return await this.validateTmdbUrl(
            url,
            targetMediaType,
            maxItems,
            libraryCache
          );
        case 'imdb':
          return await this.validateImdbUrl(
            url,
            targetMediaType,
            maxItems,
            libraryCache
          );
        case 'letterboxd':
          return await this.validateLetterboxdUrl(
            url,
            targetMediaType,
            maxItems,
            libraryCache
          );
        case 'mdblist':
          return await this.validateMdblistUrl(
            url,
            targetMediaType,
            libraryCache
          );
        default:
          return false;
      }
    } catch (error) {
      logger.debug(`URL validation failed for ${url}:`, {
        label: 'RandomListManager',
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Validate Trakt URL for media type compatibility
   */
  private static async validateTraktUrl(
    url: string,
    targetMediaType: 'movie' | 'tv',
    maxItems: number,
    libraryCache?: LibraryItemsCache
  ): Promise<boolean> {
    try {
      // Import TraktAPI to check the list
      const { getSettings } = await import('@server/lib/settings');
      const settings = getSettings();
      const apiKey = settings.trakt.clientId || settings.trakt.apiKey;

      if (!apiKey) {
        return false; // Can't validate without API key
      }

      const { default: TraktAPI } = await import('@server/api/trakt');
      const traktClient = new TraktAPI({
        clientId: apiKey,
        accessToken: settings.trakt.accessToken,
        clientSecret: settings.trakt.clientSecret,
        refreshToken: settings.trakt.refreshToken,
        tokenExpiresAt: settings.trakt.tokenExpiresAt,
        redirectUri: buildTraktRedirectUri(settings),
        onTokenRefreshed: (tokens) => persistTraktTokens(settings, tokens),
      });

      // Extract list slug from URL (e.g., https://trakt.tv/users/username/lists/listname or https://app.trakt.tv/users/username/lists/listname)
      const match = url.match(/\/users\/([^/]+)\/lists\/([^/?]+)/);
      if (!match) {
        return false;
      }

      const [, username, listSlug] = match;

      // Get list items with limit to check media types
      // Preserve original domain (trakt.tv or app.trakt.tv)
      const domain = url.includes('app.trakt.tv') ? 'app.trakt.tv' : 'trakt.tv';
      const listUrl = `https://${domain}/users/${username}/lists/${listSlug}`;
      const listItems = await traktClient.getCustomList(
        listUrl,
        Math.min(maxItems, 50)
      );

      // Filter items by target media type
      const targetItems = listItems.filter((item: TraktListResponse) => {
        return targetMediaType === 'movie' ? item.movie : item.show;
      });

      // Skip maxItems validation - let the normal collection filtering handle it
      // This allows smaller lists that would still produce valid collections

      // If library cache is provided, check that we have at least 4 items in Plex library
      if (libraryCache) {
        // Build efficient lookup sets from library cache
        const userTmdbIds = new Set<number>();
        const userTvdbIds = new Set<number>();
        const userImdbIds = new Set<string>();

        for (const libraryKey in libraryCache) {
          const libraryItems = libraryCache[libraryKey];
          for (const item of libraryItems) {
            if (item.Guid) {
              for (const guid of item.Guid) {
                if (guid.id.startsWith('tmdb://')) {
                  const tmdbId = parseInt(guid.id.replace('tmdb://', ''), 10);
                  if (!isNaN(tmdbId)) {
                    userTmdbIds.add(tmdbId);
                  }
                } else if (guid.id.startsWith('tvdb://')) {
                  const tvdbId = parseInt(guid.id.replace('tvdb://', ''), 10);
                  if (!isNaN(tvdbId)) {
                    userTvdbIds.add(tvdbId);
                  }
                } else if (guid.id.startsWith('imdb://')) {
                  const imdbId = guid.id.replace('imdb://', '');
                  userImdbIds.add(imdbId);
                }
              }
            }
          }
        }

        let plexMatchCount = 0;
        for (const item of targetItems) {
          const mediaItem =
            targetMediaType === 'movie' ? item.movie : item.show;
          if (!mediaItem || !mediaItem.ids) continue;

          // Check for matches using available IDs
          const tmdbId = mediaItem.ids.tmdb;
          const tvdbId =
            targetMediaType === 'tv'
              ? (mediaItem.ids as { tvdb?: number }).tvdb
              : undefined; // tvdb only exists on shows
          const imdbId = mediaItem.ids.imdb;

          if (
            (tmdbId && userTmdbIds.has(tmdbId)) ||
            (tvdbId && userTvdbIds.has(tvdbId)) ||
            (imdbId && userImdbIds.has(imdbId))
          ) {
            plexMatchCount++;
            if (plexMatchCount >= 4) {
              return true; // Found enough matches in Plex library!
            }
          }
        }

        // Need at least 4 matches in Plex library for custom lists
        return false;
      }

      // Fallback: if no library cache, just check media type compatibility
      return true;
    } catch (error) {
      return false;
    }
  }

  /**
   * Validate TMDB URL for media type compatibility
   */
  private static async validateTmdbUrl(
    url: string,
    targetMediaType: 'movie' | 'tv',
    maxItems: number,
    libraryCache?: LibraryItemsCache
  ): Promise<boolean> {
    try {
      // TMDB collections are movie-only by design
      if (targetMediaType === 'tv') {
        return false;
      }

      // Extract collection ID from URL
      const collectionIdMatch = url.match(/\/collection\/(\d+)/);
      if (!collectionIdMatch) {
        return false;
      }

      const collectionId = collectionIdMatch[1];

      // Import TMDB API to check the collection
      const { default: TmdbAPI } = await import('@server/api/themoviedb');
      const tmdbClient = new TmdbAPI();

      // Get collection details
      const collectionData: {
        parts?: { id?: number; release_date?: string }[];
      } = await tmdbClient.getCollection({
        collectionId: parseInt(collectionId, 10),
      });

      if (!collectionData || !collectionData.parts) {
        return false;
      }

      // Count valid movie items (filter out any invalid entries)
      const validMovieCount = collectionData.parts.filter(
        (part: { id?: number; release_date?: string }) =>
          part && part.id && part.release_date
      ).length;

      // For franchise collections, check we have at least 2 items in Plex library
      if (libraryCache) {
        // Build efficient TMDB ID lookup set from library cache
        const userTmdbIds = new Set<number>();
        for (const libraryKey in libraryCache) {
          const libraryItems = libraryCache[libraryKey];
          for (const item of libraryItems) {
            if (item.Guid) {
              for (const guid of item.Guid) {
                if (guid.id.startsWith('tmdb://')) {
                  const tmdbId = parseInt(guid.id.replace('tmdb://', ''), 10);
                  if (!isNaN(tmdbId)) {
                    userTmdbIds.add(tmdbId);
                  }
                }
              }
            }
          }
        }

        let plexMatchCount = 0;
        for (const part of collectionData.parts) {
          if (!part || !part.id) continue;

          // Fast O(1) lookup using Set
          if (userTmdbIds.has(part.id)) {
            plexMatchCount++;
            if (plexMatchCount >= 2) {
              return true; // Found a suitable franchise collection!
            }
          }
        }

        // Need at least 2 matches in Plex library for franchise collections
        return false;
      }

      // Fallback: if no library cache, just check it's a valid movie collection
      return targetMediaType === 'movie' && validMovieCount >= 2;
    } catch (error) {
      return false;
    }
  }

  /**
   * Validate IMDb URL for media type compatibility
   */
  private static async validateImdbUrl(
    url: string,
    targetMediaType: 'movie' | 'tv',
    maxItems: number,
    libraryCache?: LibraryItemsCache
  ): Promise<boolean> {
    try {
      // If library cache is provided, check that we have at least 4 items in Plex library
      if (libraryCache) {
        // Use ImdbAxiosClient which has WAF token cookies (same as actual sync)
        const { ImdbAxiosClient } = await import(
          '@server/lib/collections/utils/ImdbAxiosClient'
        );
        const axiosInstance = await ImdbAxiosClient.getInstance();

        // Fetch the IMDb list page
        const response = await axiosInstance.get(url, {
          timeout: 15000,
        });

        // Parse using __NEXT_DATA__ parser (same as actual sync for custom lists)
        const ImdbCollections = await import(
          '@server/lib/collections/sources/imdb'
        );
        const imdbCollections = new ImdbCollections.default();
        const pageData = imdbCollections.parseNextDataFromHtml(
          response.data,
          'validation'
        );
        const imdbItems = pageData ? pageData.items : [];

        // Filter items by target media type
        const targetItems = imdbItems.filter((item) => {
          return targetMediaType === 'movie'
            ? item.type === 'movie'
            : item.type === 'tv';
        });

        // Skip maxItems validation - let the normal collection filtering handle it
        // This allows smaller lists that would still produce valid collections

        // Build efficient TMDB ID lookup set from library cache
        const userTmdbIds = new Set<number>();

        for (const libraryKey in libraryCache) {
          const libraryItems = libraryCache[libraryKey];
          for (const item of libraryItems) {
            if (item.Guid) {
              for (const guid of item.Guid) {
                if (guid.id.startsWith('tmdb://')) {
                  const tmdbId = parseInt(guid.id.replace('tmdb://', ''), 10);
                  if (!isNaN(tmdbId)) {
                    userTmdbIds.add(tmdbId);
                  }
                }
              }
            }
          }
        }

        // For IMDb validation, we need to resolve TMDB IDs like the actual sync process does
        const ImdbCollectionsModule = await import(
          '@server/lib/collections/sources/imdb'
        );
        const imdbValidator = new ImdbCollectionsModule.default();

        let plexMatchCount = 0;
        for (const item of targetItems) {
          try {
            // Resolve TMDB ID from IMDb ID (same logic as actual sync)
            const { episodeTmdbId } =
              await imdbValidator.resolveEpisodeAndShowTmdbIds(
                item.imdbId,
                item.type
              );
            const tmdbId = episodeTmdbId;

            // Check if this TMDB ID exists in user's Plex library
            if (tmdbId && userTmdbIds.has(tmdbId)) {
              plexMatchCount++;
              if (plexMatchCount >= 4) {
                return true; // Found enough matches in Plex library!
              }
            }
          } catch (error) {
            // Skip items that fail TMDB ID resolution
            continue;
          }
        }

        // Need at least 4 matches in Plex library for custom lists
        return false;
      }

      // Fallback: if no library cache, assume IMDb lists can contain both movies and TV shows
      return true;
    } catch (error) {
      return false;
    }
  }

  /**
   * Validate Letterboxd URL for media type compatibility
   */
  private static async validateLetterboxdUrl(
    url: string,
    targetMediaType: 'movie' | 'tv',
    maxItems: number,
    libraryCache?: LibraryItemsCache
  ): Promise<boolean> {
    try {
      // Letterboxd is movie-only, so only valid for movie collections
      if (targetMediaType !== 'movie') {
        return false;
      }

      // If library cache is provided, check that we have at least 4 items in Plex library
      if (libraryCache) {
        // Checked within the last days (e.g. by the nightly preparation)
        // Custom and starred lists were picked by hand: one film is enough
        const favorite = this.drawFavorites.has(normalizeListUrl(url));
        // Found lists need as many films as the row keeps after fetching
        const minMatches = favorite ? 1 : this.drawMinMatches;
        const known = this.readValidated()[normalizeListUrl(url)];
        const enough = this.checkedEnough(known, minMatches);
        if (known && enough !== undefined) {
          if (!enough) {
            // Still the best one if nothing better turns up
            if (
              (known.hits ?? 0) > (this.drawBest?.hits ?? 0) &&
              (!known.title ||
                (isAllowedListTitle(known.title, this.drawAllowsCountry) &&
                  !isChartListTitle(known.title, this.drawAllowsRanking)))
            ) {
              this.drawBest = { url, hits: known.hits ?? 0 };
            }
            return false;
          }
          return (
            !known.title ||
            favorite ||
            (isAllowedListTitle(known.title, this.drawAllowsCountry) &&
              !isChartListTitle(known.title, this.drawAllowsRanking))
          );
        }
        // Page budget of this draw used up: only checked lists from here on
        if (this.drawPageChecks >= this.MAX_DRAW_PAGE_CHECKS) return false;
        this.drawPageChecks++;
        const { getSettings } = await import('@server/lib/settings');
        const usePlainHttpValidation =
          getSettings().main.letterboxdUsePlainHttp ?? true;
        let html: string;
        if (usePlainHttpValidation) {
          const { LetterboxdHttpClient } = await import(
            '@server/lib/collections/utils/LetterboxdHttpClient'
          );
          html = await LetterboxdHttpClient.fetchPage(url);
        } else {
          const { CloudflareSolver } = await import(
            '@server/lib/collections/utils/CloudflareSolver'
          );
          html = await CloudflareSolver.fetchPage(url);
        }
        this.drawSourceErrors = 0;

        // Only English or German lists
        const pageTitle = html
          .match(/<title>([^<]+)<\/title>/i)?.[1]
          ?.replace(/&#0?39;|&#x27;/g, "'")
          .replace(/&amp;/g, '&')
          .replace(/&lrm;|&rlm;/g, '')
          .replace(/,\s*a\s+list\s+of\s+films?\s+by.*$/i, '')
          .replace(/\s*(•|&bull;|\||-)\s*Letterboxd.*$/i, '');
        if (
          pageTitle &&
          !this.drawFavorites.has(normalizeListUrl(url)) &&
          (!isAllowedListTitle(pageTitle, this.drawAllowsCountry) ||
            isChartListTitle(pageTitle, this.drawAllowsRanking))
        ) {
          logger.debug(`Skipping list by title: ${pageTitle}`, {
            label: 'RandomListManager',
            url,
          });
          return false;
        }

        // Parse the HTML to extract Letterboxd items using the proper parser
        const LetterboxdCollections = await import(
          '@server/lib/collections/sources/letterboxd'
        );
        const letterboxdCollections =
          new LetterboxdCollections.LetterboxdCollectionSync();
        // The whole first page (up to 100 films): the row needs up to
        // minLibraryItems of them
        const letterboxdItems = letterboxdCollections.parseLetterboxdListHtml(
          html,
          Math.min(maxItems, 100)
        );

        // Skip maxItems validation - let the normal collection filtering handle it
        // This allows smaller lists that would still produce valid collections

        // Build efficient lookup sets from library cache
        const userTmdbIds = new Set<number>();
        const userImdbIds = new Set<string>();

        for (const libraryKey in libraryCache) {
          const libraryItems = libraryCache[libraryKey];
          for (const item of libraryItems) {
            if (item.Guid) {
              for (const guid of item.Guid) {
                if (guid.id.startsWith('tmdb://')) {
                  const tmdbId = parseInt(guid.id.replace('tmdb://', ''), 10);
                  if (!isNaN(tmdbId)) {
                    userTmdbIds.add(tmdbId);
                  }
                } else if (guid.id.startsWith('imdb://')) {
                  const imdbId = guid.id.replace('imdb://', '');
                  userImdbIds.add(imdbId);
                }
              }
            }
          }
        }

        // For Letterboxd validation, resolve TMDB IDs in batches of 25 concurrently
        const { default: TmdbAPI } = await import('@server/api/themoviedb');
        const tmdbClient = new TmdbAPI();

        const batchSize = 25;
        let plexMatchCount = 0;

        for (let i = 0; i < letterboxdItems.length; i += batchSize) {
          const batch = letterboxdItems.slice(i, i + batchSize);
          const batchIds = await Promise.all(
            batch.map(async (item) => {
              try {
                const searchResults = await tmdbClient.searchMovies({
                  query: item.title,
                  year: item.year,
                });
                if (searchResults.results && searchResults.results.length > 0) {
                  return searchResults.results[0].id;
                }
                return null;
              } catch {
                return null;
              }
            })
          );

          plexMatchCount += batchIds.filter(
            (id) => id !== null && userTmdbIds.has(id)
          ).length;

          if (plexMatchCount >= minMatches) {
            this.rememberValidated(url, true, pageTitle, plexMatchCount);
            return true;
          }
        }

        // Too few matches in the Plex library
        this.rememberValidated(url, false, pageTitle, plexMatchCount);
        if (plexMatchCount > (this.drawBest?.hits ?? 0)) {
          this.drawBest = { url, hits: plexMatchCount };
        }
        return false;
      }

      // Fallback: if no library cache, just check it's a movie collection
      return targetMediaType === 'movie';
    } catch (error) {
      this.noteCheckError(error);
      return false;
    }
  }

  /**
   * Determine if a TMDB collection meets quality criteria
   */
  private static isQualityTmdbCollection(
    collectionData: { parts?: unknown[] },
    maxItems: number
  ): boolean {
    if (!collectionData || !collectionData.parts) {
      return false;
    }

    // Only criterion: collection must have at least maxItems movies
    return collectionData.parts.length >= maxItems;
  }
}

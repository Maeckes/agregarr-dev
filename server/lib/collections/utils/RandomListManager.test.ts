import type { CollectionConfig } from '@server/lib/settings';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 30_000 });

const state = vi.hoisted(() => ({ settings: undefined as unknown }));

// Fall back to real settings: RandomListManager calls getSettings() at module load time
vi.mock('@server/lib/settings', async (importOriginal) => {
  const actual = (await importOriginal()) as { getSettings: () => unknown };
  return {
    ...actual,
    getSettings: () => state.settings ?? actual.getSettings(),
  };
});

const fixtureHtml = fs.readFileSync(
  path.join(__dirname, '__fixtures__', 'letterboxd-lists-popular-root.html'),
  'utf-8'
);
const DISTINCT_LIST_COUNT = 18;

const fetchPage = vi.fn(async (url: string) => {
  if (url.includes('/page/')) {
    throw new Error('Request failed with status code 403');
  }
  return fixtureHtml;
});

vi.mock('@server/lib/collections/utils/LetterboxdHttpClient', () => ({
  LetterboxdHttpClient: { fetchPage: (url: string) => fetchPage(url) },
}));

const fetchPagesBatch = vi.fn(async (urls: string[], limit: number) => {
  void urls;
  void limit;
  return new Map<string, string>();
});

vi.mock('@server/lib/collections/utils/CloudflareSolver', () => ({
  CloudflareSolver: {
    fetchPagesBatch: (urls: string[], limit: number) =>
      fetchPagesBatch(urls, limit),
  },
}));

vi.mock('@server/logger', () => ({
  default: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

const tmdbMock = vi.hoisted(() => ({
  getMovie: vi.fn(),
  getCollection: vi.fn(),
}));

vi.mock('@server/api/themoviedb', () => ({
  default: class {
    getMovie = tmdbMock.getMovie;
    getCollection = tmdbMock.getCollection;
  },
}));

import { prefetchAllLibraryItems } from '@server/lib/collections/core/CollectionUtilities';
import {
  normalizeListUrl,
  otherThemes,
  RandomListManager,
  takenRowNames,
} from './RandomListManager';

const manager = RandomListManager as unknown as {
  discoverLetterboxdLists(): Promise<string[]>;
};

describe('discoverLetterboxdLists (plain HTTP)', () => {
  it('fetches only the popular root, never a /page/ URL', async () => {
    state.settings = { main: { letterboxdUsePlainHttp: true } };
    fetchPage.mockClear();

    const result = await manager.discoverLetterboxdLists();

    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage).toHaveBeenCalledWith(
      'https://letterboxd.com/lists/popular/'
    );
    expect(result).toHaveLength(DISTINCT_LIST_COUNT);
  });
});

describe('discoverLetterboxdLists (solver)', () => {
  it('keeps the random 3-page draw', async () => {
    state.settings = { main: { letterboxdUsePlainHttp: false } };
    fetchPagesBatch.mockClear();

    await manager.discoverLetterboxdLists();

    expect(fetchPagesBatch).toHaveBeenCalledTimes(1);
    const [urls] = fetchPagesBatch.mock.calls[0];
    expect(urls).toHaveLength(3);
    const nonRoot = urls.filter(
      (u: string) => u !== 'https://letterboxd.com/lists/popular/'
    );
    for (const u of nonRoot) {
      expect(u).toMatch(/\/lists\/popular\/page\/\d+\/$/);
    }
  });
});

describe('random list exclusions', () => {
  const pool = [
    'https://letterboxd.com/a/list/roulette/',
    'https://letterboxd.com/b/list/keep-me/',
    'https://letterboxd.com/c/list/also-kept/',
  ];
  const internals = RandomListManager as unknown as {
    configDir: string;
    getDiscoveredUrls(): Promise<string[]>;
    FALLBACK_LISTS: Record<string, string[]>;
  };
  const originalConfigDir = internals.configDir;
  afterEach(() => {
    internals.configDir = originalConfigDir;
    RandomListManager.clearCache();
  });

  const withConfig = async (content: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'random-lists-'));
    fs.writeFileSync(path.join(dir, 'letterboxd.txt'), content);
    internals.configDir = dir;
    RandomListManager.clearCache();
    vi.spyOn(internals, 'getDiscoveredUrls').mockResolvedValue([...pool]);
    try {
      return await RandomListManager.getRandomUrls('letterboxd', 'movie');
    } finally {
      vi.restoreAllMocks();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  it('leaves the discovered pool untouched without exclude lines', async () => {
    const urls = await withConfig('enabled=false\nhttps://x.com/list/\n');
    expect(urls).toEqual(pool);
  });

  it('drops excluded lists whatever the slash, case, www or query', async () => {
    const urls = await withConfig(
      'enabled=false\nexclude=https://www.Letterboxd.com/a/list/roulette?sort=x\n'
    );
    expect(urls).toEqual(pool.slice(1));
  });

  it('falls back to the built-in lists when every discovered list is excluded', async () => {
    const urls = await withConfig(
      pool.map((u) => `EXCLUDE = ${u}`).join('\n') + '\n'
    );
    expect(urls).toEqual(internals.FALLBACK_LISTS.letterboxd);
  });

  it('returns nothing when discovered and built-in lists are all excluded', async () => {
    const urls = await withConfig(
      [...pool, ...internals.FALLBACK_LISTS.letterboxd]
        .map((u) => `exclude=${u}`)
        .join('\n') + '\n'
    );
    expect(urls).toEqual([]);
  });

  it('does not treat an exclude line as a configured list', async () => {
    const urls = await withConfig(`enabled=true\nexclude=${pool[0]}\n`);
    expect(urls).toEqual(pool.slice(1));
  });

  it('normalises list URLs for comparison', () => {
    expect(normalizeListUrl(' HTTP://www.imdb.com/list/ls123/#x ')).toBe(
      'imdb.com/list/ls123'
    );
  });

  it.each([
    [
      'https://www.themoviedb.org/collection/1570-alien-collection',
      'https://www.themoviedb.org/collection/1570',
    ],
    [
      'https://letterboxd.com/a/list/roulette/page/2/',
      'https://letterboxd.com/a/list/roulette/',
    ],
    [
      'https://letterboxd.com/a/list/roulette/by/rating/',
      'https://letterboxd.com/a/list/roulette/',
    ],
    [
      'https://app.trakt.tv/users/u/lists/x?sort=rank',
      'https://trakt.tv/users/u/lists/x',
    ],
    [
      'https://m.imdb.com/list/ls004285815/',
      'https://www.imdb.com/list/ls004285815/',
    ],
  ])('matches %s to %s', (copied, generated) => {
    expect(normalizeListUrl(copied)).toBe(normalizeListUrl(generated));
  });

  it('keeps distinct lists apart', () => {
    expect(
      normalizeListUrl('https://letterboxd.com/a/list/roulette/')
    ).not.toBe(normalizeListUrl('https://letterboxd.com/a/list/roulette-2/'));
    expect(
      normalizeListUrl('https://www.themoviedb.org/collection/15')
    ).not.toBe(normalizeListUrl('https://www.themoviedb.org/collection/1570'));
  });

  it('filters the TMDB library-backed pick too', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'random-lists-'));
    const excludedUrl = 'https://www.themoviedb.org/collection/1570';
    const keptUrl = 'https://www.themoviedb.org/collection/9485';
    fs.writeFileSync(
      path.join(dir, 'tmdb.txt'),
      `exclude=${excludedUrl}-alien-collection\n`
    );
    internals.configDir = dir;
    RandomListManager.clearCache();
    const tmdb = RandomListManager as unknown as {
      getDiscoveredUrls(): Promise<string[]>;
      getTmdbCollectionsFromLibrary(): Promise<string[]>;
    };
    vi.spyOn(tmdb, 'getDiscoveredUrls').mockResolvedValue([keptUrl]);
    vi.spyOn(tmdb, 'getTmdbCollectionsFromLibrary').mockResolvedValue([
      excludedUrl,
      keptUrl,
    ]);
    try {
      for (let i = 0; i < 10; i++) {
        const url = await RandomListManager.getRandomUrl(
          'tmdb',
          50,
          'movie',
          {} as never
        );
        expect(url).toBe(keptUrl);
      }
    } finally {
      vi.restoreAllMocks();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prefers the user tmdb.txt over the library pool when enabled', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'random-lists-'));
    const userUrl = 'https://www.themoviedb.org/collection/777001';
    const libraryUrl = 'https://www.themoviedb.org/collection/424242';
    fs.writeFileSync(path.join(dir, 'tmdb.txt'), `enabled=true\n${userUrl}\n`);
    internals.configDir = dir;
    RandomListManager.clearCache();
    const tmdb = RandomListManager as unknown as {
      getTmdbCollectionsFromLibrary(): Promise<string[]>;
      validateUrlForMediaType(): Promise<boolean>;
    };
    vi.spyOn(tmdb, 'getTmdbCollectionsFromLibrary').mockResolvedValue([
      libraryUrl,
    ]);
    vi.spyOn(tmdb, 'validateUrlForMediaType').mockResolvedValue(true);
    try {
      for (let i = 0; i < 5; i++) {
        RandomListManager.clearCache();
        expect(
          await RandomListManager.getRandomUrl('tmdb', 50, 'movie', {} as never)
        ).toBe(userUrl);
      }
    } finally {
      vi.restoreAllMocks();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('still uses the library pool when every discovered and built-in TMDB collection is excluded', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'random-lists-'));
    const discovered = 'https://www.themoviedb.org/collection/1570';
    const libraryOnly = 'https://www.themoviedb.org/collection/424242';
    fs.writeFileSync(
      path.join(dir, 'tmdb.txt'),
      [discovered, ...internals.FALLBACK_LISTS.tmdb]
        .map((u) => `exclude=${u}`)
        .join('\n')
    );
    internals.configDir = dir;
    RandomListManager.clearCache();
    const tmdb = RandomListManager as unknown as {
      getDiscoveredUrls(): Promise<string[]>;
      getTmdbCollectionsFromLibrary(): Promise<string[]>;
    };
    vi.spyOn(tmdb, 'getDiscoveredUrls').mockResolvedValue([discovered]);
    vi.spyOn(tmdb, 'getTmdbCollectionsFromLibrary').mockResolvedValue([
      discovered,
      libraryOnly,
    ]);
    try {
      expect(
        await RandomListManager.getRandomUrl('tmdb', 50, 'movie', {} as never)
      ).toBe(libraryOnly);
    } finally {
      vi.restoreAllMocks();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('buildTmdbCollectionsFromLibrary media type', () => {
  const builder = RandomListManager as unknown as {
    buildTmdbCollectionsFromLibrary(
      cache: Record<string, unknown[]>,
      now: number
    ): Promise<string[]>;
  };

  it('looks up only movies, never a TV show that has no tvdb guid', async () => {
    tmdbMock.getMovie.mockReset();
    tmdbMock.getCollection.mockReset();
    tmdbMock.getMovie.mockResolvedValue({ belongs_to_collection: null });

    const contents: Record<string, unknown[]> = {
      '1': [
        {
          ratingKey: '11',
          title: 'Show A',
          type: 'show',
          Guid: [{ id: 'imdb://tt0000001' }, { id: 'tmdb://2002' }],
        },
        {
          ratingKey: '12',
          title: 'Show B',
          type: 'show',
          Guid: [{ id: 'tmdb://2003' }, { id: 'tvdb://3003' }],
        },
      ],
      '2': [
        {
          ratingKey: '21',
          title: 'Film',
          type: 'movie',
          Guid: [{ id: 'imdb://tt0000002' }, { id: 'tmdb://1001' }],
        },
      ],
    };
    const plex = {
      getLibraries: async () => [
        { key: '1', type: 'show' },
        { key: '2', type: 'movie' },
      ],
      getLibraryContents: async (key: string) => ({ items: contents[key] }),
    };
    const cache = await prefetchAllLibraryItems(plex as never);

    await builder.buildTmdbCollectionsFromLibrary(
      cache as unknown as Record<string, unknown[]>,
      Date.now()
    );

    const looked = tmdbMock.getMovie.mock.calls.map(
      (c: { movieId: number }[]) => c[0].movieId
    );
    expect(looked).toEqual([1001]);
  });
});

const mdblistMock = vi.hoisted(() => ({
  getTopLists: vi.fn(),
  searchLists: vi.fn(),
}));

vi.mock('@server/api/mdblist', () => ({
  default: class {
    getTopLists = mdblistMock.getTopLists;
    searchLists = mdblistMock.searchLists;
  },
}));

describe('MDBList random pool', () => {
  const internals = RandomListManager as unknown as {
    configDir: string;
    getDiscoveredUrls(
      sourceType: string,
      targetMediaType?: 'movie' | 'tv'
    ): Promise<string[]>;
  };
  const originalConfigDir = internals.configDir;
  afterEach(() => {
    internals.configDir = originalConfigDir;
    state.settings = undefined;
  });

  const summary = (over: Record<string, unknown>) => ({
    id: 1,
    user_id: 1,
    user_name: 'curator',
    name: 'Great Dramas',
    slug: 'great-dramas',
    description: '',
    mediatype: 'movie',
    items: 100,
    likes: 10,
    ...over,
  });

  it('splits by media type, drops junk lists and persists the pool', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'random-lists-'));
    internals.configDir = dir;
    state.settings = { mdblist: { apiKey: 'test' } };
    mdblistMock.getTopLists.mockResolvedValue([
      summary({}),
      summary({
        slug: 'best-shows',
        name: 'Mind-Bending Shows',
        mediatype: 'show',
      }),
      summary({ slug: 'my-watchlist', name: 'My Watchlist' }),
      summary({ slug: 'tiny', name: 'Tiny', items: 3 }),
      summary({ slug: 'secret', name: 'Secret', private: true }),
    ]);
    mdblistMock.searchLists.mockResolvedValue([]);
    try {
      const movies = await internals.getDiscoveredUrls('mdblist', 'movie');
      expect(movies).toEqual([
        'https://mdblist.com/lists/curator/great-dramas',
      ]);

      mdblistMock.getTopLists.mockClear();
      const shows = await internals.getDiscoveredUrls('mdblist', 'tv');
      expect(shows).toEqual(['https://mdblist.com/lists/curator/best-shows']);
      // Served from the persisted pool, no new API calls
      expect(mdblistMock.getTopLists).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(dir, 'mdblist-pool.json'))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('normalizes MDBList URLs', () => {
    expect(
      normalizeListUrl('https://mdblist.com/lists/curator/great-dramas/?x=1')
    ).toBe('mdblist.com/lists/curator/great-dramas');
  });
});

describe('MDBList chart lists', () => {
  const internals = RandomListManager as unknown as {
    toMdblistPoolEntry(s: Record<string, unknown>): unknown;
  };
  const base = {
    user_name: 'u',
    slug: 's',
    mediatype: 'show',
    items: 50,
    likes: 1,
  };
  it.each([
    "Trakt's Trending Shows",
    'Most Watched Shows This Week',
    'Top 10 on Netflix',
    'Latest TV Shows',
    'Popular Movies',
  ])('drops chart list %s', (name) => {
    expect(internals.toMdblistPoolEntry({ ...base, name })).toBeNull();
  });
  it('keeps themed lists', () => {
    expect(
      internals.toMdblistPoolEntry({ ...base, name: 'Slow Burn Crime Dramas' })
    ).not.toBeNull();
  });
});

describe('list library (re-tag and block)', () => {
  const internals = RandomListManager as unknown as { configDir: string };
  const originalConfigDir = internals.configDir;
  let dir: string;
  const cozy = 'https://letterboxd.com/a/list/cozy-winter-films/';
  const xmas = 'https://letterboxd.com/b/list/christmas-classics/';
  const other = 'https://letterboxd.com/c/list/rainy-day-movies/';

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'random-lists-'));
    internals.configDir = dir;
    fs.writeFileSync(
      path.join(dir, 'letterboxd-themes.json'),
      JSON.stringify({
        cozy: { at: Date.now(), urls: [cozy, xmas, other] },
      })
    );
  });
  afterEach(() => {
    internals.configDir = originalConfigDir;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('moves a re-tagged list to its new theme', async () => {
    await RandomListManager.updateListLibrary(xmas, { tags: ['Christmas'] });
    const cozyLists = RandomListManager.getFoundThemeLists(
      'letterboxd',
      ['cozy'],
      'movie'
    ).map((l) => l.url);
    expect(cozyLists).toEqual([cozy, other]);
    const xmasLists = RandomListManager.getFoundThemeLists(
      'letterboxd',
      ['christmas'],
      'movie'
    );
    expect(xmasLists.map((l) => [l.url, l.tag])).toEqual([[xmas, 'christmas']]);
  });

  it('a plus keeps only lists found under both tags', async () => {
    fs.writeFileSync(
      path.join(dir, 'letterboxd-themes.json'),
      JSON.stringify({
        comedy: { at: Date.now(), urls: [cozy, xmas] },
        crime: { at: Date.now(), urls: [xmas, other] },
      })
    );
    const { themeTags } = await import(
      '@server/lib/collections/program/schedule'
    );
    expect(themeTags('Crime + Comedy, cozy')).toEqual(['comedy+crime', 'cozy']);
    expect(
      RandomListManager.getFoundThemeLists('letterboxd', ['comedy+crime']).map(
        (l) => l.url
      )
    ).toEqual([xmas]);
    await RandomListManager.updateListLibrary(other, {
      tags: ['comedy', 'crime'],
    });
    expect(
      RandomListManager.getFoundThemeLists('letterboxd', ['comedy+crime']).map(
        (l) => l.url
      )
    ).toEqual([other, xmas]);
  });

  it('blocks a list everywhere and can allow it again', async () => {
    await RandomListManager.updateListLibrary(other, { blocked: true });
    expect(
      RandomListManager.getFoundThemeLists('letterboxd', ['cozy']).map(
        (l) => l.url
      )
    ).toEqual([cozy, xmas]);
    await RandomListManager.updateListLibrary(other, { blocked: false });
    expect(RandomListManager.readListLibrary()).toEqual({});
  });
});

describe('rows that are off today', () => {
  afterEach(() => {
    state.settings = undefined;
  });

  const offRow = {
    id: 'row1',
    isActive: false,
    lastRandomUrl: 'https://letterboxd.com/a/list/kept/',
    lastRandomTitle: 'Kept list',
  };

  it('keep their current list instead of drawing', async () => {
    const { RandomListManager } = await import('./RandomListManager');
    state.settings = { plex: { collectionConfigs: [offRow] } };
    await expect(
      RandomListManager.getRandomUrlWithTitle(
        'letterboxd',
        9999,
        'movie',
        undefined,
        'row1-lib2'
      )
    ).resolves.toEqual({
      url: 'https://letterboxd.com/a/list/kept/',
      title: 'Kept list',
    });
  });

  it('draw on a manual sync', async () => {
    const { RandomListManager } = await import('./RandomListManager');
    state.settings = {
      main: {},
      plex: { collectionConfigs: [{ ...offRow, id: 'row2' }] },
    };
    RandomListManager.requestDraw('row2');
    const spy = vi
      .spyOn(
        RandomListManager as unknown as { getRandomUrl: () => unknown },
        'getRandomUrl'
      )
      .mockResolvedValue(null);
    await RandomListManager.getRandomUrlWithTitle(
      'letterboxd',
      9999,
      'movie',
      undefined,
      'row2'
    );
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('custom and starred lists', () => {
  const rank = (
    RandomListManager as unknown as {
      rankRandomCandidates: (
        urls: string[],
        usage: unknown,
        random?: () => number
      ) => { ranked: string[] };
    }
  ).rankRandomCandidates.bind(RandomListManager);
  const urls = Array.from(
    { length: 20 },
    (_, i) => `https://letterboxd.com/u/list/l${i}/`
  );
  const usage = (share: number) => ({
    inUse: new Set<string>(),
    coolingDown: new Set<string>(),
    lastUsed: new Map<string, number>(),
    favorites: new Set([normalizeListUrl(urls[17])]),
    favoriteShare: share,
  });

  it('go first on a share of the draws', () => {
    expect(rank(urls, usage(33), () => 0.1).ranked[0]).toBe(urls[17]);
  });

  it('compete normally on the other draws', () => {
    const firsts = new Set(
      Array.from(
        { length: 30 },
        () => rank(urls, usage(33), () => 0.9).ranked[0]
      )
    );
    expect(firsts.size).toBeGreaterThan(1);
  });
});

describe('near-duplicate rows', () => {
  const internals = RandomListManager as unknown as { configDir: string };
  const originalConfigDir = internals.configDir;
  let dir: string;
  const keys = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => String(from + i));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'random-lists-'));
    internals.configDir = dir;
    state.settings = {
      plex: {
        collectionConfigs: [
          { id: 'top', name: 'Best of', isActive: true },
          { id: 'off', name: 'Off today', isActive: false },
          { id: 'me', name: 'Moods', isActive: true },
        ],
      },
    };
  });
  afterEach(() => {
    internals.configDir = originalConfigDir;
    state.settings = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('finds a row that already shows most of the titles', async () => {
    RandomListManager.rememberRowItems('top', 'https://x/top', keys(0, 100));
    const hit = await RandomListManager.findOverlappingRow('me', keys(20, 60));
    expect(hit?.configId).toBe('top');
    expect(hit?.share).toBe(1);
  });

  it('allows a few shared titles', async () => {
    RandomListManager.rememberRowItems('top', 'https://x/top', keys(0, 100));
    await expect(
      RandomListManager.findOverlappingRow('me', keys(90, 140))
    ).resolves.toBeNull();
  });

  it('ignores rows that are off and the row itself', async () => {
    RandomListManager.rememberRowItems('off', 'https://x/off', keys(0, 50));
    RandomListManager.rememberRowItems('me-2', 'https://x/me', keys(0, 50));
    await expect(
      RandomListManager.findOverlappingRow('me', keys(0, 50))
    ).resolves.toBeNull();
  });

  it('remembers which list the titles came from', () => {
    RandomListManager.rememberRowItems('me', 'https://x/a', keys(0, 5));
    expect(RandomListManager.rememberedRowUrl('me')).toBe('https://x/a');
  });
});

describe('lists checked in advance', () => {
  const internals = RandomListManager as unknown as {
    configDir: string;
    rememberValidated(url: string, ok: boolean, title?: string): void;
    rankRandomCandidates(
      urls: string[],
      usage: unknown
    ): { ranked: string[]; freshCount: number };
  };
  const originalConfigDir = internals.configDir;
  let dir: string;
  const urls = Array.from(
    { length: 20 },
    (_, i) => `https://letterboxd.com/u/list/p${i}/`
  );
  const usage = {
    inUse: new Set<string>(),
    coolingDown: new Set<string>(),
    lastUsed: new Map<string, number>(),
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'random-lists-'));
    internals.configDir = dir;
  });
  afterEach(() => {
    internals.configDir = originalConfigDir;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('go first among fresh lists', () => {
    internals.rememberValidated(urls[13], true, 'Rainy day films');
    internals.rememberValidated(urls[4], false, 'Thin list');
    for (let i = 0; i < 10; i++) {
      const { ranked } = internals.rankRandomCandidates(urls, usage);
      expect(ranked[0]).toBe(urls[13]);
    }
  });

  it('skip the page fetch when the check is recent', async () => {
    internals.rememberValidated(urls[2], true, 'Rainy day films');
    internals.rememberValidated(urls[3], false, 'Thin list');
    fetchPage.mockClear();
    const validate = (
      RandomListManager as unknown as {
        validateLetterboxdUrl(
          url: string,
          media: 'movie' | 'tv',
          max: number,
          cache: object
        ): Promise<boolean>;
      }
    ).validateLetterboxdUrl.bind(RandomListManager);
    await expect(validate(urls[2], 'movie', 50, {})).resolves.toBe(true);
    await expect(validate(urls[3], 'movie', 50, {})).resolves.toBe(false);
    expect(fetchPage).not.toHaveBeenCalled();
  });
});

describe('marked lists (star and like)', () => {
  it('get a larger share the more there are, up to 70%', () => {
    expect(RandomListManager.markedShare(0)).toBe(0);
    expect(RandomListManager.markedShare(2)).toBe(20);
    expect(Math.round(RandomListManager.markedShare(10))).toBe(56);
    expect(RandomListManager.markedShare(100)).toBe(70);
  });

  it('a liked list can go first, a starred one more often', () => {
    const rank = (
      RandomListManager as unknown as {
        rankRandomCandidates: (
          urls: string[],
          usage: unknown,
          random?: () => number
        ) => { ranked: string[] };
      }
    ).rankRandomCandidates.bind(RandomListManager);
    const urls = Array.from(
      { length: 10 },
      (_, i) => `https://letterboxd.com/u/list/m${i}/`
    );
    const usage = {
      inUse: new Set<string>(),
      coolingDown: new Set<string>(),
      lastUsed: new Map<string, number>(),
      favorites: new Set([normalizeListUrl(urls[2])]),
      liked: new Set([normalizeListUrl(urls[7])]),
    };
    const firsts = Array.from(
      { length: 400 },
      () => rank(urls, usage, Math.random).ranked[0]
    );
    const star = firsts.filter((u) => u === urls[2]).length;
    const like = firsts.filter((u) => u === urls[7]).length;
    expect(like).toBeGreaterThan(0);
    expect(star).toBeGreaterThan(like);
  });

  it('liked lists join the row only under the theme they were liked for', async () => {
    state.settings = {
      plex: {
        collectionConfigs: [
          {
            id: 'r',
            likedLists: [
              {
                url: 'https://letterboxd.com/a/list/noir-night/',
                tags: ['noir'],
              },
              { url: 'https://letterboxd.com/a/list/any/' },
            ],
          },
        ],
      },
    };
    const apply = (
      RandomListManager as unknown as {
        applyRowLists(
          id: string,
          source: string,
          urls: string[],
          theme?: string
        ): Promise<string[]>;
      }
    ).applyRowLists.bind(RandomListManager);
    const noir = await apply('r', 'letterboxd', [], 'noir');
    expect(noir).toContain('https://letterboxd.com/a/list/noir-night/');
    expect(noir).toContain('https://letterboxd.com/a/list/any/');
    const horror = await apply('r', 'letterboxd', [], 'horror');
    expect(horror).not.toContain('https://letterboxd.com/a/list/noir-night/');
    state.settings = undefined;
  });
  it('a row without tags rotates only its custom lists', async () => {
    state.settings = {
      plex: {
        collectionConfigs: [
          {
            id: 'c',
            ownLists: [{ url: 'https://letterboxd.com/a/list/mine/' }],
          },
        ],
      },
    };
    const apply = (
      RandomListManager as unknown as {
        applyRowLists(
          id: string,
          source: string,
          urls: string[],
          theme?: string
        ): Promise<string[]>;
      }
    ).applyRowLists.bind(RandomListManager);
    const found = 'https://letterboxd.com/b/list/found/';
    expect(await apply('c', 'letterboxd', [found])).toEqual([
      'https://letterboxd.com/a/list/mine/',
    ]);
    expect(await apply('c', 'letterboxd', [found], 'fun')).toContain(found);
    state.settings = undefined;
  });
});

describe('library films a found list needs', () => {
  it('uses minLibraryItems, default 10, at most maxItems', () => {
    expect(RandomListManager.minLibraryFilms({ maxItems: 100 })).toBe(10);
    expect(
      RandomListManager.minLibraryFilms({ maxItems: 100, minLibraryItems: 3 })
    ).toBe(3);
    expect(RandomListManager.minLibraryFilms({ maxItems: 5 })).toBe(5);
  });

  it('reads stored checks against the need of the row', () => {
    const checked = (
      RandomListManager as unknown as {
        checkedEnough(
          e: { ok: boolean; at: number; hits?: number } | undefined,
          need: number
        ): boolean | undefined;
      }
    ).checkedEnough.bind(RandomListManager);
    const at = Date.now();
    expect(checked({ ok: false, at, hits: 6 }, 10)).toBe(false);
    expect(checked({ ok: false, at, hits: 6 }, 4)).toBe(true);
    expect(checked({ ok: true, at, hits: 4 }, 10)).toBeUndefined();
    expect(checked({ ok: true, at, hits: 12 }, 10)).toBe(true);
    // Old checks (4 films) without a count
    expect(checked({ ok: true, at }, 10)).toBeUndefined();
    expect(checked({ ok: false, at }, 10)).toBe(false);
    expect(checked({ ok: true, at: 0, hits: 50 }, 10)).toBeUndefined();
  });
});

describe('unreachable source', () => {
  it('tells network failures from bad lists', () => {
    expect(
      RandomListManager.isUnreachableError(
        new Error('[MDBList] getaddrinfo EAI_AGAIN api.mdblist.com')
      )
    ).toBe(true);
    expect(
      RandomListManager.isUnreachableError({ code: 'ETIMEDOUT', message: '' })
    ).toBe(true);
    expect(
      RandomListManager.isUnreachableError(
        new Error('[MDBList] HTTP 404 Not Found - List not found.')
      )
    ).toBe(false);
  });
});

describe('list names another row already has', () => {
  const row = (id: string, name: string, libraryId: string) =>
    ({ id, name, libraryId } as CollectionConfig);

  it('collects the names of the other rows in the same library', () => {
    const me = row('1', 'Sitcoms', '4');
    const taken = takenRowNames(
      [
        me,
        row('2', 'Miniseries', '4'),
        row('3', 'Comedy', '1'),
        row('4', 'DYNAMIC_RANDOM_TITLE', '4'),
      ],
      me
    );
    expect([...taken]).toEqual(['miniseries']);
  });

  it('offers the rotation without the current theme', () => {
    expect(
      otherThemes(['miniseries', 'sitcom', 'comfort'], 'Miniseries').sort()
    ).toEqual(['comfort', 'sitcom']);
  });

  it('recognises a drawn list named like another row', () => {
    const rm = RandomListManager as unknown as {
      drawTakenNames: Set<string> | null;
      drawTitlePrefix: string;
      titleTaken: (t: string) => boolean;
    };
    rm.drawTakenNames = new Set(['miniseries']);
    rm.drawTitlePrefix = '';
    expect(rm.titleTaken(' Miniseries')).toBe(true);
    expect(rm.titleTaken('Best Miniseries')).toBe(false);
    rm.drawTakenNames = null;
  });
});

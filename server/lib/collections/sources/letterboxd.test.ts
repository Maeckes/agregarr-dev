import { LetterboxdCollectionSync } from '@server/lib/collections/sources/letterboxd';
import fs from 'fs';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({ main: {}, plex: {} }),
}));
vi.mock('@server/api/themoviedb', () => ({ default: class {} }));

const fixture = (name: string) =>
  fs.readFileSync(
    path.join(__dirname, '..', 'utils', '__fixtures__', name),
    'utf-8'
  );

describe('parseLetterboxdListHtml on a cloned list', () => {
  const sync = new LetterboxdCollectionSync();

  it('ignores the "Cloned from" sidebar posters', () => {
    const items = sync.parseLetterboxdListHtml(
      fixture('letterboxd-cloned-list-page1.html'),
      9999
    );
    expect(items.map((i) => i.title)).toEqual([
      'Häxan',
      'Day of Wrath',
      'The White Reindeer',
    ]);
  });

  it('returns nothing past the end of the list', () => {
    const items = sync.parseLetterboxdListHtml(
      fixture('letterboxd-cloned-list-past-end.html'),
      9999
    );
    expect(items).toEqual([]);
  });
});

describe('library index for random lists', () => {
  const sync = new LetterboxdCollectionSync() as unknown as {
    buildLibraryIndex: (
      cache: unknown,
      mediaType: 'movie' | 'tv'
    ) => {
      ids: Set<number>;
      hasTitle: (i: { title: string; year: number }) => boolean;
    };
  };
  const year = (y: number) => Date.UTC(y, 5, 1) / 1000;
  const cache = {
    '1': [
      {
        ratingKey: '1',
        title: 'Landscape in the Mist',
        type: 'movie',
        releaseDate: year(1988),
        Guid: [{ id: 'tmdb://2675' }, { id: 'imdb://tt0096300' }],
      },
      {
        ratingKey: '2',
        title: 'Amélie & Co',
        type: 'movie',
        releaseDate: year(2001),
      },
      {
        ratingKey: '3',
        title: 'A Show',
        type: 'show',
        releaseDate: year(2010),
        Guid: [{ id: 'tmdb://99' }],
      },
    ],
  };

  it('collects TMDB ids of the media type only', () => {
    const index = sync.buildLibraryIndex(cache, 'movie');
    expect([...index.ids]).toEqual([2675]);
  });

  it('matches titles loosely and within a year', () => {
    const index = sync.buildLibraryIndex(cache, 'movie');
    expect(index.hasTitle({ title: 'Landscape In The Mist', year: 1989 })).toBe(
      true
    );
    expect(index.hasTitle({ title: 'Amelie and Co.', year: 2001 })).toBe(true);
    expect(index.hasTitle({ title: 'Landscape in the Mist', year: 1995 })).toBe(
      false
    );
    expect(index.hasTitle({ title: 'A Show', year: 2010 })).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import {
  applyThemeToTitle,
  easterSunday,
  eventCovers,
  isProgramOffAir,
  listInSeason,
  localDay,
  parseListWhen,
  removedFromPlexWhenInactive,
  resolveActiveTheme,
  resolveDaySpec,
  rotationPeriod,
  rotationThemeIndex,
  seasonFromTitle,
  setSeasonMode,
  themeTags,
} from './schedule';

const iso = (ms: number | null) =>
  ms === null ? null : new Date(ms).toISOString().slice(0, 10);

describe('day specs', () => {
  it('computes Easter', () => {
    expect(iso(easterSunday(2026))).toBe('2026-04-05');
    expect(iso(easterSunday(2027))).toBe('2027-03-28');
  });
  it.each([
    ['24-12', 2026, '2026-12-24'],
    ['24.12-3', 2026, '2026-12-21'],
    ['easter-2', 2026, '2026-04-03'],
    ['good-friday', 2026, '2026-04-03'],
    ['pentecost', 2026, '2026-05-24'],
    ['advent1', 2026, '2026-11-29'],
    ['advent1', 2027, '2027-11-28'],
    ['thanksgiving', 2026, '2026-11-26'],
    ['31-10+1', 2026, '2026-11-01'],
  ])('%s in %i', (spec, year, expected) => {
    expect(iso(resolveDaySpec(spec as string, year as number))).toBe(expected);
  });
  it('rejects nonsense', () => {
    expect(resolveDaySpec('soon', 2026)).toBeNull();
    expect(resolveDaySpec('32-01', 2026)).toBeNull();
  });
});

describe('resolveActiveTheme', () => {
  const program = {
    rotation: { themes: ['drama', 'thriller', 'comedy'], everyDays: 7 },
    events: [
      {
        name: 'Christmas',
        start: 'advent1',
        end: '26-12',
        theme: 'christmas, cozy',
      },
      { name: 'New Year', start: '30-12', end: '02-01', theme: 'party' },
      { name: 'Easter', start: 'easter-2', end: 'easter+1', theme: 'easter' },
    ],
  };
  const at = (s: string) => new Date(`${s}T12:00:00`);

  it('events win over the rotation', () => {
    expect(resolveActiveTheme(program, undefined, at('2026-12-10'))).toEqual({
      theme: 'christmas, cozy',
      source: 'event',
      eventName: 'Christmas',
    });
    expect(
      resolveActiveTheme(program, undefined, at('2026-04-06'))?.theme
    ).toBe('easter');
  });
  it('handles events across New Year', () => {
    expect(
      resolveActiveTheme(program, undefined, at('2027-01-01'))?.theme
    ).toBe('party');
    expect(
      resolveActiveTheme(program, undefined, at('2026-12-31'))?.theme
    ).toBe('party');
  });
  it('rotates weekly from the anchor', () => {
    expect(
      resolveActiveTheme(program, undefined, at('2026-01-05'))?.theme
    ).toBe('drama');
    expect(
      resolveActiveTheme(program, undefined, at('2026-01-12'))?.theme
    ).toBe('thriller');
    expect(
      resolveActiveTheme(program, undefined, at('2026-01-19'))?.theme
    ).toBe('comedy');
    expect(
      resolveActiveTheme(program, undefined, at('2026-01-26'))?.theme
    ).toBe('drama');
    expect(
      resolveActiveTheme(program, undefined, at('2025-12-29'))?.theme
    ).toBe('comedy');
  });
  it('falls back to the default theme, then none', () => {
    expect(resolveActiveTheme({}, 'lonely', at('2026-06-01'))).toEqual({
      theme: 'lonely',
      source: 'default',
    });
    expect(resolveActiveTheme(undefined, '', at('2026-06-01'))).toBeNull();
  });
  it('makes tag slugs', () => {
    expect(
      themeTags('Cozy, Christmas Movies; urban loneliness|Amélie')
    ).toEqual(['cozy', 'christmas-movies', 'urban-loneliness', 'amelie']);
  });
});

describe('isProgramOffAir', () => {
  const christmasOnly = {
    subtype: 'random',
    program: {
      events: [
        { name: 'Xmas', start: 'advent1', end: '26-12', theme: 'christmas' },
      ],
    },
  };
  it('is off air outside its events', () => {
    expect(
      isProgramOffAir(christmasOnly, new Date('2026-07-01T12:00:00'))
    ).toBe(true);
    expect(
      isProgramOffAir(christmasOnly, new Date('2026-12-20T12:00:00'))
    ).toBe(false);
  });
  it('is always on with a rotation or default theme', () => {
    const july = new Date('2026-07-01T12:00:00');
    expect(
      isProgramOffAir({ ...christmasOnly, randomTheme: 'cozy' }, july)
    ).toBe(false);
    expect(isProgramOffAir({ subtype: 'random' }, july)).toBe(false);
  });
});

describe('removedFromPlexWhenInactive', () => {
  const christmasOnly = {
    subtype: 'random',
    program: {
      events: [{ name: 'Xmas', start: '19-12', end: '26-12', theme: 'xmas' }],
    },
  };
  it('counts event-only rows between events as removed', () => {
    expect(
      removedFromPlexWhenInactive(
        christmasOnly,
        new Date('2026-12-27T12:00:00')
      )
    ).toBe(true);
    expect(
      removedFromPlexWhenInactive(
        christmasOnly,
        new Date('2026-12-20T12:00:00')
      )
    ).toBe(false);
  });
  it('follows the time restriction flag otherwise', () => {
    const july = new Date('2026-07-01T12:00:00');
    expect(
      removedFromPlexWhenInactive(
        { timeRestriction: { removeFromPlexWhenInactive: true } },
        july
      )
    ).toBe(true);
    expect(removedFromPlexWhenInactive({ subtype: 'random' }, july)).toBe(
      false
    );
  });
});

describe('shuffled rotation', () => {
  const themes = ['horror', 'drama', 'comedy', 'thriller', 'sci-fi'];
  const at = (iso: string) =>
    resolveActiveTheme(
      { rotation: { themes, everyDays: 1, shuffle: true } },
      undefined,
      new Date(iso)
    )?.theme;

  it('keeps one theme for the whole period', () => {
    expect(at('2026-03-10T01:00:00')).toBe(at('2026-03-10T23:00:00'));
  });

  it('mixes the order and stays within the themes', () => {
    const picks: string[] = [];
    for (let d = 1; d <= 28; d++) {
      picks.push(at(`2026-02-${String(d).padStart(2, '0')}T12:00:00`)!);
    }
    expect(new Set(picks).size).toBeGreaterThan(2);
    expect(picks.every((p) => themes.includes(p))).toBe(true);
    const inOrder = picks.every(
      (p, i) =>
        i === 0 ||
        themes.indexOf(p) === (themes.indexOf(picks[i - 1]) + 1) % themes.length
    );
    expect(inOrder).toBe(false);
  });
});

describe('theme in titles', () => {
  const program = {
    rotation: { themes: ['sci-fi'], everyDays: 1 },
    events: [
      {
        name: 'Christmas',
        start: '20-12',
        end: '26-12',
        theme: 'christmas, cozy',
      },
    ],
  };

  it('uses the rotation theme in title case', () => {
    expect(
      applyThemeToTitle(
        'Genre: {theme}',
        program,
        undefined,
        new Date('2026-12-09T12:00:00')
      )
    ).toBe('Genre: Sci-Fi');
  });

  it('uses the event name during an event', () => {
    expect(
      applyThemeToTitle(
        'Genre: {theme}',
        program,
        undefined,
        new Date('2026-12-24T12:00:00')
      )
    ).toBe('Genre: Christmas');
  });

  it('leaves other titles alone and handles no theme', () => {
    expect(applyThemeToTitle('Sundance', program, undefined)).toBe('Sundance');
    expect(applyThemeToTitle('Genre: {theme}', undefined, 'rom com')).toBe(
      'Genre: Rom Com'
    );
    expect(applyThemeToTitle('Genre: {theme}', undefined, undefined)).toBe(
      'Genre'
    );
  });
});

describe('list seasons', () => {
  it('guesses the season from a title', () => {
    expect(seasonFromTitle('Cozy Fall Movies')).toBe('autumn');
    expect(seasonFromTitle('Spooky season classics for Halloween')).toBe(
      'halloween'
    );
    expect(seasonFromTitle('Christmas comfort')).toBe('christmas');
    expect(seasonFromTitle('Rainy day films')).toBeUndefined();
  });

  it('skips a list out of its season', () => {
    const dec = new Date(2026, 11, 10);
    const oct = new Date(2026, 9, 10);
    expect(listInSeason(undefined, 'Cozy Fall Movies', dec)).toBe(false);
    expect(listInSeason(undefined, 'Cozy Fall Movies', oct)).toBe(true);
    expect(listInSeason('any', 'Cozy Fall Movies', dec)).toBe(true);
    expect(listInSeason('christmas', 'Cozy Fall Movies', dec)).toBe(true);
    expect(listInSeason(undefined, 'Rainy day films', dec)).toBe(true);
  });

  it('handles own ranges across New Year', () => {
    expect(listInSeason('01-12..28-02', null, new Date(2027, 0, 15))).toBe(
      true
    );
    expect(listInSeason('01-12..28-02', null, new Date(2027, 4, 15))).toBe(
      false
    );
    expect(parseListWhen('nonsense')).toBeNull();
  });
});

describe('rotation picked by hand', () => {
  const rotation = {
    themes: ['a', 'b', 'c'],
    everyDays: 7,
    anchor: '2026-01-05',
  };
  const day = localDay(new Date(2026, 11, 10));

  it('plays the picked theme for the current period only', () => {
    const period = rotationPeriod(rotation, day);
    const picked = { ...rotation, current: { theme: 'c', period } };
    expect(rotation.themes[rotationThemeIndex(picked, day)]).toBe('c');
    const nextWeek = day + 7 * 24 * 60 * 60 * 1000;
    expect(rotationThemeIndex(picked, nextWeek)).toBe(
      rotationThemeIndex(rotation, nextWeek)
    );
  });
});

describe('season rows', () => {
  const program = {
    events: [
      { name: 'Spring', start: '20-03', end: '20-06', theme: 'spring' },
      { name: 'Summer', start: '21-06', end: '22-09', theme: 'summer' },
      { name: 'Autumn', start: '23-09', end: '20-12', theme: 'autumn' },
      { name: 'Winter', start: '21-12', end: '19-03', theme: 'winter, snow' },
    ],
  };
  const row = { subtype: 'random', program };

  it('plays the season of the day all year', () => {
    const at = (m: number, d: number) =>
      resolveActiveTheme(program, undefined, new Date(2027, m - 1, d))
        ?.eventName;
    expect(at(12, 20)).toBe('Autumn');
    expect(at(12, 21)).toBe('Winter');
    expect(at(1, 15)).toBe('Winter');
    expect(at(3, 20)).toBe('Spring');
    expect(at(6, 21)).toBe('Summer');
    expect(at(9, 23)).toBe('Autumn');
    for (let m = 0; m < 12; m++) {
      expect(isProgramOffAir(row, new Date(2027, m, 15))).toBe(false);
    }
  });
});

describe('end of February', () => {
  const winter = { name: 'Winter', start: '01-12', end: '29-02', theme: 'w' };
  it('covers 29 Feb in leap years and stops at 28 Feb otherwise', () => {
    expect(eventCovers(winter, localDay(new Date(2028, 1, 29)))).toBe(true);
    expect(eventCovers(winter, localDay(new Date(2028, 2, 1)))).toBe(false);
    expect(eventCovers(winter, localDay(new Date(2027, 1, 28)))).toBe(true);
    expect(eventCovers(winter, localDay(new Date(2027, 2, 1)))).toBe(false);
  });
});

describe('season mode', () => {
  it('switches list seasons between months and astronomy', () => {
    const dec15 = new Date(2026, 11, 15);
    expect(listInSeason('winter', null, dec15)).toBe(true);
    setSeasonMode('astronomical');
    expect(listInSeason('winter', null, dec15)).toBe(false);
    expect(listInSeason('autumn', null, dec15)).toBe(true);
    setSeasonMode('meteorological');
    expect(listInSeason('autumn', null, dec15)).toBe(false);
  });
});

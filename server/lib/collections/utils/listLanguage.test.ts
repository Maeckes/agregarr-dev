import { describe, expect, it } from 'vitest';
import {
  isAllowedListTitle,
  isChartListTitle,
  themeAllowsCountry,
} from './listLanguage';

describe('isAllowedListTitle', () => {
  it.each([
    'Top 250 Films with the Most Fans',
    'Movies everyone should watch at least once during their lifetime',
    'Psychosexual dramas, nihilistic fever dreams & surrealism with a touch of humour',
    'for when you want to feel something',
    'Good Films, 90 Minutes or Less',
    'Die Hard and other Christmas movies',
    'Amélie and other cozy films',
    'Robert De Niro essentials',
    'Die besten Filme aller Zeiten und mehr',
    'Filme, die man gesehen haben muss',
    'A24',
  ])('keeps %s', (title) => {
    expect(isAllowedListTitle(title)).toBe(true);
  });

  it.each([
    "Deleuze - Cinéma : L'image-mouvement et L'image-temps",
    'Les meilleurs films de tous les temps',
    'Las mejores películas de terror para ver con amigos',

    'Filmes para ver antes de morrer',
    'Лучшие фильмы',
    '映画ベスト100',
  ])('drops %s', (title) => {
    expect(isAllowedListTitle(title)).toBe(false);
  });
});

describe('country cinema lists', () => {
  it('skips lists about one foreign country', () => {
    expect(isAllowedListTitle('Top Rated Malaysian Movies')).toBe(false);
    expect(isAllowedListTitle('Top Rated Indian Shows')).toBe(false);
    expect(isAllowedListTitle('Best K-Drama of all time')).toBe(false);
    expect(isAllowedListTitle('French New Wave essentials')).toBe(false);
  });

  it('keeps English and German lists', () => {
    expect(isAllowedListTitle('Indiana Jones and friends')).toBe(true);
    expect(isAllowedListTitle('Best British Crime Shows')).toBe(true);
    expect(isAllowedListTitle('Deutsche Klassiker')).toBe(true);
  });
});

describe('ranking lists', () => {
  it.each([
    "BFI: 2012 Director's top 100 films",
    'The New York Times 100 Best Movies of the 21st Century',
    'IMDb Top 250',
    'Top 250 Films with the Most Fans',
    'Best Movies of All Time',
    'Sight and Sound 2022',
    'Die besten Filme aller Zeiten',
    '1001 movies you must see before you die',
    'Top Rated New Series',
    'Top Rated TV Series of the Last 10 Years',
    '2024 ranked',
    '100% on RottenTomatoes.com',
    'Top Movies',
    'Netflix Shows',
    'Disney+ Movies',
    'Amazon Prime Movies',
  ])('skips %s', (title) => {
    expect(isChartListTitle(title)).toBe(true);
  });

  it.each([
    'for when you want to feel something',
    'Good Films, 90 Minutes or Less',
    'Sundance 2024',
    'Befriending the lyrical loneliness',
    'Robert De Niro essentials',
    'oscar winners',
    'Mindfuck Movies',
    'Based on a True Story',
    'Sci-Fi Shows',
    'Crime Shows',
    'Netflix and chill comfort movies',
  ])('keeps %s', (title) => {
    expect(isChartListTitle(title)).toBe(false);
  });
});

describe('country themes', () => {
  it('know a country or world theme', () => {
    expect(themeAllowsCountry('italian cinema')).toBe(true);
    expect(themeAllowsCountry('korean-cinema')).toBe(true);
    expect(themeAllowsCountry('world cinema')).toBe(true);
    expect(themeAllowsCountry('cozy, rainy day')).toBe(false);
  });

  it('keep country lists for such themes only', () => {
    expect(isAllowedListTitle('Italian Cinema')).toBe(false);
    expect(isAllowedListTitle('Italian Cinema', true)).toBe(true);
    expect(isAllowedListTitle('South Korean Cinema', true)).toBe(true);
  });
});

describe('themeAllowsRanking', () => {
  it('keeps rankings for best-of themes only', async () => {
    const { themeAllowsRanking, isChartListTitle } = await import(
      './listLanguage'
    );
    expect(themeAllowsRanking('top 250')).toBe(true);
    expect(themeAllowsRanking('best-of')).toBe(true);
    expect(themeAllowsRanking('1001')).toBe(true);
    expect(themeAllowsRanking('horror')).toBe(false);
    expect(isChartListTitle('Letterboxd Top 250', true)).toBe(false);
    expect(isChartListTitle('Trending This Week', true)).toBe(true);
    expect(isChartListTitle('Letterboxd Top 250')).toBe(true);
  });
});

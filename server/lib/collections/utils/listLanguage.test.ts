import { describe, expect, it } from 'vitest';
import { isAllowedListTitle } from './listLanguage';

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

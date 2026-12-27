import { describe, expect, it } from 'vitest';
import { parseLetterboxdRating } from './missingItems';

describe('parseLetterboxdRating', () => {
  it('reads the twitter meta tag', () => {
    expect(
      parseLetterboxdRating(
        '<meta name="twitter:data2" content="4.51 out of 5" />'
      )
    ).toBe(4.51);
  });

  it('falls back to the JSON-LD rating', () => {
    expect(
      parseLetterboxdRating(
        '"aggregateRating":{"bestRating":5,"reviewCount":8,"ratingValue":3.2,"worstRating":0.5}'
      )
    ).toBe(3.2);
  });

  it('returns null without a rating', () => {
    expect(parseLetterboxdRating('<html></html>')).toBeNull();
  });
});

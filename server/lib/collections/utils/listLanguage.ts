// Rough "is this list title English or German?" check for random list picks.
// Titles are short, so this scores function words instead of running full
// language detection.

const ALLOWED_WORDS = new Set(
  [
    // English
    'the a an of and or for to in on with my our your you i we best great good films film movies movie shows show series list lists all every ever that this when what who about from by is are be watch should must top time favourite favorite',
    // German
    'der die das und mit für fur ein eine nicht ist von zu auf im den dem zum zur beste besten bester filme serien alle aller zeiten meine unsere sollte muss',
  ]
    .join(' ')
    .split(' ')
);

// Function words of other languages that are not common English/German words
const FOREIGN_WORDS = new Set(
  [
    // French
    'le la les du et un une pour avec dans sur au aux ce cette qui que pas est sont mes mon ma ses son nos vos l d qu c j n s plus tous toutes meilleurs',
    // Spanish / Portuguese / Italian
    'de el los las y con para por del una uno al lo como más mas os do da dos das em não nao um uma il gli della delle dei degli che di è mejores melhores migliori',
    // Dutch
    'het een van en voor niet ik je',
  ]
    .join(' ')
    .split(' ')
);

const FOREIGN_CINEMA = new RegExp(
  '\\b(' +
    [
      'indian',
      'bollywood',
      'tollywood',
      'kollywood',
      'tamil',
      'telugu',
      'malayalam',
      'hindi',
      'kannada',
      'bengali',
      'punjabi',
      'marathi',
      'pakistani',
      'bangladeshi',
      'malaysian',
      'indonesian',
      'filipino',
      'philippine',
      'thai',
      'vietnamese',
      'chinese',
      'taiwanese',
      'cantonese',
      'mandarin',
      'korean',
      'k-?drama',
      'japanese',
      'turkish',
      'iranian',
      'persian',
      'arabic',
      'egyptian',
      'nigerian',
      'nollywood',
      'brazilian',
      'mexican',
      'argentin(?:e|ian)',
      'colombian',
      'chilean',
      'peruvian',
      'latin american',
      'spanish',
      'french',
      'italian',
      'portuguese',
      'dutch',
      'polish',
      'russian',
      'ukrainian',
      'czech',
      'hungarian',
      'romanian',
      'greek',
      'swedish',
      'danish',
      'norwegian',
      'finnish',
      'icelandic',
      'nordic',
      'scandinavian',
      'israeli',
    ].join('|') +
    ')\\b(?! (?:remakes?|setting|food|cuisine))',
  'i'
);

/**
 * A theme about a country or world cinema ("italian cinema", "korean",
 * "world cinema"): its rows want exactly the lists the country filter drops
 */
export function themeAllowsCountry(theme?: string | null): boolean {
  if (!theme) return false;
  const text = theme.replace(/[-+]/g, ' ');
  return (
    FOREIGN_CINEMA.test(text) || /\b(world|international|foreign)\b/i.test(text)
  );
}

export function isAllowedListTitle(
  title: string,
  allowCountry = false
): boolean {
  const text = title.normalize('NFC').toLowerCase();

  // Non-Latin scripts (Greek, Cyrillic, Hebrew, Arabic, Thai, CJK, Hangul)
  if (/[Ͱ-ϿЀ-ӿ֐-ۿ฀-๿぀-ヿ㐀-鿿가-힯]/.test(text)) {
    return false;
  }

  const words = text.split(/[^a-zÀ-ɏ]+/).filter(Boolean);
  let allowed = 0;
  let foreign = 0;
  for (const w of words) {
    if (ALLOWED_WORDS.has(w)) allowed++;
    else if (FOREIGN_WORDS.has(w)) foreign++;
  }
  const accented = (text.match(/[À-ÖØ-öø-ɏ]/g) ?? []).filter(
    (c) => !'äöüß'.includes(c)
  ).length;

  // Lists about one country's output ("Top Rated Malaysian Movies") are
  // mostly titles in other languages, even when the list name is English
  if (!allowCountry && FOREIGN_CINEMA.test(text)) return false;

  if (foreign >= 2 && foreign > allowed) return false;
  if (foreign >= 1 && allowed === 0 && accented > 0) return false;
  return true;
}

// Auto-updating charts (trending, popular, new releases, ...): Agregarr has
// its own sources for these, so they are not themed random picks
const CHART_TITLE =
  /\b(trending|popular|most (watched|played|anticipated|collected|liked)|this (week|month|year)|of the (week|month)|weekly|daily|top ?10|box ?office|new (releases?|on|this)|latest|recently|upcoming|coming soon|now playing|airing|on (netflix|hbo|disney|prime|apple|hulu|max|paramount)|streaming|pirated|torrent)\b/i;

// Rankings and canons ("Top 100", "Sight & Sound", "NYT 100 Best"): they
// overlap heavily, so random rows would keep showing the same classics
const RANKING_TITLE =
  /\b(top ?\d{2,4}|\d{2,4} (best|greatest|essential|must)|(best|greatest) (films?|movies?|shows?|series|tv)\b.{0,25}\b(ever|of all|of the (\d{2}(st|nd|rd|th) )?century)|of all[- ]time|all[- ]time|aller zeiten|sight (and|&) sound|afi|bfi|imdb|rotten ?tomatoes|metacritic|criterion|canon|1001|directors?'?s? (top|poll)|critics'? (top|poll)|nyt|new york times|guardian|rolling stone|letterboxd top|official top|top[- ]rated|highest[- ]rated|best new|new (series|shows?|movies?|films?|tv)|last \d+ years|ranked|must[- ]see|they shoot pictures)\b/i;

// Generic catalogs ("Top Movies", "Netflix Shows", "Disney+ Movies"): no
// theme, just whatever a service or site has
const CATALOG_TITLE =
  /^\s*(top|best|netflix|hbo|max|disney\+?|amazon( prime)?|prime( video)?|hulu|bbc|apple tv\+?|paramount\+?|peacock|showtime|starz)\s+(originals?\s+)?(movies?|films?|shows?|series|tv shows?)\s*$/i;

export function isChartListTitle(title: string, allowRanking = false): boolean {
  if (allowRanking) return CHART_TITLE.test(title);
  return (
    CHART_TITLE.test(title) ||
    RANKING_TITLE.test(title) ||
    CATALOG_TITLE.test(title)
  );
}

/** Themes that ask for rankings and canons ("best of", "top 250") keep them */
export function themeAllowsRanking(theme?: string | null): boolean {
  if (!theme) return false;
  const text = theme.replace(/[-+]/g, ' ');
  return /\b(best of|top( ?\d+)?|canon|classics?|greatest|essentials?|must see|1001|all time|rank(ed|ings?)?)\b/i.test(
    text
  );
}

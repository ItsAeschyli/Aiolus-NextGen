const TURKISH_CHAR_MAP: Readonly<Record<string, string>> = {
  İ: 'i',
  I: 'i',
  ı: 'i',
  i: 'i',
  Ç: 'c',
  ç: 'c',
  Ğ: 'g',
  ğ: 'g',
  Ö: 'o',
  ö: 'o',
  Ş: 's',
  ş: 's',
  Ü: 'u',
  ü: 'u',
  Â: 'a',
  â: 'a',
  Î: 'i',
  î: 'i',
  Û: 'u',
  û: 'u',
  ß: 'ss',
};

/**
 * Folds Turkish and Latin diacritics into ASCII lowercase alphanumeric words
 * separated by single spaces, handling Turkish dotted/dotless I (`İ`, `I`, `ı`)
 * cleanly regardless of runtime locale.
 *
 * Examples:
 * - `foldTurkish('İstanbul')` === `'istanbul'`
 * - `foldTurkish('Iğdır')` === `'igdir'`
 * - `foldTurkish('Çankaya')` === `'cankaya'`
 * - `foldTurkish('Hakkâri')` === `'hakkari'`
 */
export function foldTurkish(input: string): string {
  if (!input) {
    return '';
  }

  // Normalize to NFC first so decomposed sequences (e.g. I + U+0307) become precomposed.
  const nfc = input.normalize('NFC');

  let mapped = '';
  for (const ch of nfc) {
    mapped += TURKISH_CHAR_MAP[ch] ?? ch;
  }

  // Strip any remaining combining diacritical marks (e.g. stray U+0307 or European accents),
  // lowercase, and normalize non-alphanumeric runs to single spaces.
  return mapped
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Normalizes a user-entered search string for Turkish-aware prefix/substring matching.
 */
export function normalizeSearchQuery(input: string): string {
  return foldTurkish(input);
}

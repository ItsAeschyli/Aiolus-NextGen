import { describe, expect, it } from 'vitest';
import { foldTurkish, normalizeSearchQuery } from './turkish.js';

describe('foldTurkish', () => {
  it('folds all Turkish dotted/dotless I and diacritic characters accurately', () => {
    expect(foldTurkish('İstanbul')).toBe('istanbul');
    expect(foldTurkish('İSTANBUL')).toBe('istanbul');
    expect(foldTurkish('istanbul')).toBe('istanbul');
    expect(foldTurkish('Iğdır')).toBe('igdir');
    expect(foldTurkish('IĞDIR')).toBe('igdir');
    expect(foldTurkish('Çankaya')).toBe('cankaya');
    expect(foldTurkish('ÇANKAYA')).toBe('cankaya');
    expect(foldTurkish('Şanlıurfa')).toBe('sanliurfa');
    expect(foldTurkish('Gümüşhane')).toBe('gumushane');
    expect(foldTurkish('Ödemiş')).toBe('odemis');
    expect(foldTurkish('Diyarbakır')).toBe('diyarbakir');
    expect(foldTurkish('İzmir')).toBe('izmir');
  });

  it('folds circumflex vowels and European diacritics', () => {
    expect(foldTurkish('Hakkâri')).toBe('hakkari');
    expect(foldTurkish('Kâğıthane')).toBe('kagithane');
    expect(foldTurkish('ÂÎÛâîû')).toBe('aiuaiu');
    expect(foldTurkish('München')).toBe('munchen');
    expect(foldTurkish('Zürich')).toBe('zurich');
    expect(foldTurkish('São Paulo')).toBe('sao paulo');
  });

  it('handles decomposed Unicode input (NFD) without leaving combining dots', () => {
    const decomposedIstanbul = 'I\u0307stanbul';
    const decomposedCankaya = 'C\u0327ankaya';
    expect(foldTurkish(decomposedIstanbul)).toBe('istanbul');
    expect(foldTurkish(decomposedCankaya)).toBe('cankaya');
  });

  it('strips punctuation and collapses whitespace to single spaces', () => {
    expect(foldTurkish('  Çankaya,  Ankara!  ')).toBe('cankaya ankara');
    expect(foldTurkish('Afyon-Karahisar / Merkez')).toBe('afyon karahisar merkez');
    expect(foldTurkish('')).toBe('');
    expect(foldTurkish('   ---   ')).toBe('');
  });

  it('preserves digits', () => {
    expect(foldTurkish('TR:06 Çankaya 2025')).toBe('tr 06 cankaya 2025');
  });
});

describe('normalizeSearchQuery', () => {
  it('normalizes mixed-case Turkish and ASCII queries identically', () => {
    expect(normalizeSearchQuery('  ÇANKAYA  ')).toBe('cankaya');
    expect(normalizeSearchQuery('cankaya')).toBe('cankaya');
    expect(normalizeSearchQuery('İSTANBUL')).toBe(normalizeSearchQuery('istanbul'));
    expect(normalizeSearchQuery('Iğdır')).toBe(normalizeSearchQuery('igdir'));
    expect(normalizeSearchQuery('   ')).toBe('');
  });
});

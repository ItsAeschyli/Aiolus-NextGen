import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import type { LanguageCode } from '@aeolus/shared-types';
import tr from './tr.json';
import en from './en.json';

const LANG_STORAGE_KEY = 'aeolus_lang';

export function getInitialLanguage(): LanguageCode {
  try {
    const stored = window.localStorage.getItem(LANG_STORAGE_KEY);
    if (stored === 'tr' || stored === 'en') {
      return stored;
    }
  } catch {
    // Ignore storage access errors
  }
  return 'tr';
}

export function persistLanguage(lang: LanguageCode): void {
  try {
    window.localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // Ignore storage access errors
  }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lang;
  }
}

const initialLanguage = getInitialLanguage();

void i18n.use(initReactI18next).init({
  resources: {
    tr: { translation: tr },
    en: { translation: en },
  },
  lng: initialLanguage,
  fallbackLng: 'tr',
  interpolation: {
    escapeValue: false,
  },
});

if (typeof document !== 'undefined') {
  document.documentElement.lang = initialLanguage;
}

export default i18n;

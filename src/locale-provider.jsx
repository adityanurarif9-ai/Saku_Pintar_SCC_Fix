import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import React, { useEffect } from 'react';
import id from './locales/id/index.json';
import en from './locales/en/index.json';
import ja from './locales/ja/index.json';
import { applyLightTheme } from './theme';

export const SUPPORTED_LANGUAGES = ['id', 'en', 'ja'];
export const LANGUAGE_LABELS = { id: 'Bahasa Indonesia', en: 'English', ja: '日本語' };
const LANG_KEY = 'sakupintar:language:v1';

export function getStoredLanguage() {
  try { const stored = localStorage.getItem(LANG_KEY); return SUPPORTED_LANGUAGES.includes(stored) ? stored : 'id'; }
  catch { return 'id'; }
}
export function setStoredLanguage(lng) {
  if (!SUPPORTED_LANGUAGES.includes(lng)) lng = 'id';
  try { localStorage.setItem(LANG_KEY, lng); } catch { /* storage may be blocked */ }
  if (i18n.language !== lng) i18n.changeLanguage(lng);
  try { document.documentElement.lang = lng; } catch { /* no DOM (tests) */ }
  return lng;
}

i18n.use(initReactI18next).init({
  resources: { id: { translation: id }, en: { translation: en }, ja: { translation: ja } },
  lng: getStoredLanguage(),
  fallbackLng: 'id',
  supportedLngs: SUPPORTED_LANGUAGES,
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

if (typeof document !== 'undefined') document.documentElement.lang = i18n.language || 'id';

// Pin the document to the single Light theme as soon as the app boots (also done
// in theme.js). There is no dark mode and nothing to persist.
applyLightTheme();

export default function LocaleProvider({ children }) {
  useEffect(() => { i18n.changeLanguage(getStoredLanguage()); }, []);
  return <>{children}</>;
}
export { i18n };

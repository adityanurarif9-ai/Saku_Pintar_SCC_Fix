import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getStoredTheme, setThemeMode, watchSystemTheme } from './theme';
import { SUPPORTED_LANGUAGES, LANGUAGE_LABELS, getStoredLanguage, setStoredLanguage } from './locale-provider';

const THEME_OPTIONS = [
  { value: 'light', labelKey: 'settingsThemeLight' },
  { value: 'dark', labelKey: 'settingsThemeDark' },
  { value: 'system', labelKey: 'settingsThemeSystem' },
];

/**
 * Settings view: theme selection (light/dark/system) + language selection.
 * Persisted locally so the app boots in the chosen theme/language.
 */
export default function SettingsPanel() {
  const { t } = useTranslation();
  const [theme, setThemeState] = useState(getStoredTheme());
  const [language, setLangState] = useState(getStoredLanguage());

  useEffect(() => {
    const unwatch = watchSystemTheme();
    return () => unwatch();
  }, []);

  function pickTheme(value) {
    setThemeMode(value);
    setThemeState(value);
  }
  function pickLanguage(lng) {
    setStoredLanguage(lng);
    setLangState(lng);
  }

  return <div className="settings-panel">
    <section className="settings-section">
      <h3>{t('settingsTheme')}</h3>
      <div className="theme-options" role="radiogroup" aria-label={t('settingsTheme')}>
        {THEME_OPTIONS.map(option => (
          <button key={option.value} type="button" role="radio" aria-checked={theme === option.value}
            className={`theme-option${theme === option.value ? ' selected' : ''}`}
            onClick={() => pickTheme(option.value)}>
            {t(option.labelKey)}
          </button>
        ))}
      </div>
    </section>
    <section className="settings-section">
      <h3>{t('settingsLanguage')}</h3>
      <div className="language-options" role="radiogroup" aria-label={t('settingsLanguage')}>
        {SUPPORTED_LANGUAGES.map(lng => (
          <button key={lng} type="button" role="radio" aria-checked={language === lng}
            className={`language-option${language === lng ? ' selected' : ''}`}
            onClick={() => pickLanguage(lng)}>
            {LANGUAGE_LABELS[lng]}
          </button>
        ))}
      </div>
    </section>
  </div>;
}

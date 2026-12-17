import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SUPPORTED_LANGUAGES, LANGUAGE_LABELS, getStoredLanguage, setStoredLanguage } from './locale-provider.jsx';

/**
 * Settings view: language selection only.
 * SakuPintar has a single (Light) theme, so there is no theme switcher here.
 * The language choice is persisted locally so the app boots in the chosen language.
 */
export default function SettingsPanel() {
  const { t } = useTranslation();
  const [language, setLangState] = useState(getStoredLanguage());

  function pickLanguage(lng) {
    setStoredLanguage(lng);
    setLangState(lng);
  }

  return <div className="settings-panel">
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

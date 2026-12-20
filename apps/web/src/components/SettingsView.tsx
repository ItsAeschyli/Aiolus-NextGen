import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { HazardId } from '@aiolus/shared-types';
import { exportAllOnDeviceData } from '../db/indexedDb';
import { useAppStore } from '../store/useAppStore';
import './SettingsView.css';

const ALERT_HAZARDS: ReadonlyArray<'overall' | HazardId> = [
  'overall',
  'heat',
  'flood',
  'air',
  'storm',
] as const;

export interface SettingsViewProps {
  onBackToMap: () => void;
  onOpenStatus: () => void;
  onOpenAttribution: () => void;
}

export function SettingsView({
  onBackToMap,
  onOpenStatus,
  onOpenAttribution,
}: SettingsViewProps) {
  const { t } = useTranslation();
  const detailMode = useAppStore((s) => s.detailMode);
  const setDetailMode = useAppStore((s) => s.setDetailMode);
  const unitSystem = useAppStore((s) => s.unitSystem);
  const setUnitSystem = useAppStore((s) => s.setUnitSystem);
  const language = useAppStore((s) => s.language);
  const setLanguage = useAppStore((s) => s.setLanguage);
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const savedPlaces = useAppStore((s) => s.savedPlaces);
  const activeProfileId = useAppStore((s) => s.activeProfileId);
  const alertRules = useAppStore((s) => s.alertRules);
  const triggeredAlerts = useAppStore((s) => s.triggeredAlerts);
  const upsertAlertRule = useAppStore((s) => s.upsertAlertRule);
  const removeAlertRule = useAppStore((s) => s.removeAlertRule);
  const dismissAllTriggeredAlerts = useAppStore((s) => s.dismissAllTriggeredAlerts);
  const wipeAllOnDeviceData = useAppStore((s) => s.wipeAllOnDeviceData);
  const openProfileModal = useAppStore((s) => s.openProfileModal);
  const addToast = useAppStore((s) => s.addToast);

  const [rulePlaceId, setRulePlaceId] = useState<string>('');
  const [ruleHazard, setRuleHazard] = useState<'overall' | HazardId>('overall');
  const [ruleThreshold, setRuleThreshold] = useState<number>(40);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const effectivePlaceId = rulePlaceId || savedPlaces[0]?.id || '';

  const handleAddRule = async () => {
    if (!effectivePlaceId) return;
    await upsertAlertRule({
      id: `rule-${Date.now()}`,
      profileId: activeProfileId ?? 'general',
      placeId: effectivePlaceId,
      hazard: ruleHazard,
      threshold: Math.max(0, Math.min(100, ruleThreshold)),
      enabled: true,
    });
  };

  const handleExport = async () => {
    const payload = await exportAllOnDeviceData();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `aiolus-ondevice-export-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    addToast({
      title: t('settings.exportJson'),
      message: t('settings.exportedToast'),
      tone: 'success',
    });
  };

  const handleDeleteAll = async () => {
    await wipeAllOnDeviceData();
    setConfirmDelete(false);
    addToast({
      title: t('settings.deleteAll'),
      message: t('settings.deletedToast'),
      tone: 'info',
    });
  };

  return (
    <section className="settings-view" aria-label={t('a11y.settingsRegion')}>
      <header className="settings-view__header">
        <div>
          <h2 className="settings-view__title">{t('settings.title')}</h2>
          <p className="settings-view__subtitle">{t('settings.subtitle')}</p>
        </div>
        <button type="button" className="settings-btn settings-btn--primary" onClick={onBackToMap}>
          {t('settings.backToMap')}
        </button>
      </header>

      <div className="settings-grid">
        {/* 1. Regular vs Expert Mode */}
        <article className="settings-card">
          <h3 className="settings-card__title">{t('settings.detailModeHeading')}</h3>
          <p className="settings-card__desc">{t('settings.detailModeDesc')}</p>
          <div className="settings-segmented" role="group" aria-label={t('settings.detailModeHeading')}>
            <button
              type="button"
              className={`settings-seg-btn${detailMode === 'regular' ? ' settings-seg-btn--active' : ''}`}
              aria-pressed={detailMode === 'regular'}
              onClick={() => setDetailMode('regular')}
            >
              {t('settings.regularOption')}
            </button>
            <button
              type="button"
              className={`settings-seg-btn${detailMode === 'expert' ? ' settings-seg-btn--active' : ''}`}
              aria-pressed={detailMode === 'expert'}
              onClick={() => setDetailMode('expert')}
            >
              {t('settings.expertOption')}
            </button>
          </div>
        </article>

        {/* 2. Unit System */}
        <article className="settings-card">
          <h3 className="settings-card__title">{t('settings.unitsHeading')}</h3>
          <div className="settings-segmented" role="group" aria-label={t('settings.unitsHeading')}>
            <button
              type="button"
              className={`settings-seg-btn${unitSystem === 'metric' ? ' settings-seg-btn--active' : ''}`}
              aria-pressed={unitSystem === 'metric'}
              onClick={() => setUnitSystem('metric')}
            >
              {t('settings.metricOption')}
            </button>
            <button
              type="button"
              className={`settings-seg-btn${unitSystem === 'imperial' ? ' settings-seg-btn--active' : ''}`}
              aria-pressed={unitSystem === 'imperial'}
              onClick={() => setUnitSystem('imperial')}
            >
              {t('settings.imperialOption')}
            </button>
          </div>
        </article>

        {/* 3. Language & Theme */}
        <article className="settings-card">
          <h3 className="settings-card__title">{t('settings.appearanceHeading')}</h3>
          <div className="settings-row">
            <button
              type="button"
              className={`settings-btn${language === 'tr' ? ' settings-btn--primary' : ''}`}
              aria-pressed={language === 'tr'}
              onClick={() => setLanguage('tr')}
            >
              Türkçe (TR)
            </button>
            <button
              type="button"
              className={`settings-btn${language === 'en' ? ' settings-btn--primary' : ''}`}
              aria-pressed={language === 'en'}
              onClick={() => setLanguage('en')}
            >
              English (EN)
            </button>
            <button
              type="button"
              className={`settings-btn${theme === 'light' ? ' settings-btn--primary' : ''}`}
              aria-pressed={theme === 'light'}
              onClick={() => setTheme('light', true)}
            >
              {t('header.themeLightShort')}
            </button>
            <button
              type="button"
              className={`settings-btn${theme === 'dark' ? ' settings-btn--primary' : ''}`}
              aria-pressed={theme === 'dark'}
              onClick={() => setTheme('dark', true)}
            >
              {t('header.themeDarkShort')}
            </button>
          </div>
        </article>

        {/* 4. Local Threshold Alerts */}
        <article className="settings-card settings-card--wide">
          <h3 className="settings-card__title">{t('settings.alertsHeading')}</h3>
          <p className="settings-card__desc">{t('settings.alertsDesc')}</p>

          {triggeredAlerts.length > 0 && (
            <div className="settings-alerts-triggered" role="status">
              <div className="settings-alerts-triggered__top">
                <strong>{t('settings.alertsTriggeredHeading')}</strong>
                <button
                  type="button"
                  className="settings-btn"
                  onClick={() => void dismissAllTriggeredAlerts()}
                >
                  {t('settings.alertsClearTriggered')}
                </button>
              </div>
              <ul className="settings-bullets">
                {triggeredAlerts.map((alert) => (
                  <li key={alert.id}>
                    {t('settings.alertsTriggeredLine', {
                      place: alert.placeName,
                      hazard: t(`hazards.${alert.hazard}`),
                      score: Math.round(alert.score),
                      threshold: alert.threshold,
                    })}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {savedPlaces.length === 0 ? (
            <p className="settings-card__desc">{t('settings.alertsNoPlaces')}</p>
          ) : (
            <div className="settings-alert-form">
              <label className="settings-field">
                <span>{t('settings.alertsPlaceLabel')}</span>
                <select
                  className="settings-input"
                  value={effectivePlaceId}
                  onChange={(e) => setRulePlaceId(e.target.value)}
                >
                  {savedPlaces.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="settings-field">
                <span>{t('settings.alertsHazardLabel')}</span>
                <select
                  className="settings-input"
                  value={ruleHazard}
                  onChange={(e) => setRuleHazard(e.target.value as 'overall' | HazardId)}
                >
                  {ALERT_HAZARDS.map((h) => (
                    <option key={h} value={h}>
                      {t(`hazards.${h}`)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="settings-field">
                <span>{t('settings.alertsThresholdLabel')}</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  className="settings-input tabular-nums"
                  value={ruleThreshold}
                  onChange={(e) => setRuleThreshold(Number(e.target.value) || 0)}
                />
              </label>

              <button
                type="button"
                className="settings-btn settings-btn--primary"
                onClick={() => void handleAddRule()}
              >
                {t('settings.alertsAddRule')}
              </button>
            </div>
          )}

          {alertRules.length > 0 && (
            <ul className="settings-rule-list">
              {alertRules.map((rule) => {
                const place = savedPlaces.find((p) => p.id === rule.placeId);
                return (
                  <li key={rule.id} className="settings-rule-item">
                    <span>
                      <strong>{place?.name ?? rule.placeId}</strong> · {t(`hazards.${rule.hazard}`)} ≥{' '}
                      <span className="tabular-nums">{rule.threshold}</span>
                    </span>
                    <button
                      type="button"
                      className="settings-btn"
                      onClick={() => void removeAlertRule(rule.id)}
                    >
                      {t('settings.alertsDeleteRule')}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </article>

        {/* 5. KVKK & GDPR Disclosure */}
        <article className="settings-card settings-card--wide">
          <h3 className="settings-card__title">{t('settings.privacyHeading')}</h3>
          <ul className="settings-bullets">
            <li>{t('settings.privacyPoint1')}</li>
            <li>{t('settings.privacyPoint2')}</li>
            <li>{t('settings.privacyPoint3')}</li>
          </ul>
        </article>

        {/* 6. Export JSON & Delete Everything */}
        <article className="settings-card settings-card--wide">
          <h3 className="settings-card__title">{t('settings.dataControlHeading')}</h3>
          <div className="settings-row">
            <button
              type="button"
              className="settings-btn"
              onClick={() => openProfileModal(activeProfileId)}
            >
              {t('header.profileButton')}
            </button>
            <button
              type="button"
              className="settings-btn settings-btn--primary"
              onClick={() => void handleExport()}
            >
              {t('settings.exportJson')}
            </button>
            {!confirmDelete ? (
              <button
                type="button"
                className="settings-btn settings-btn--danger"
                onClick={() => setConfirmDelete(true)}
              >
                {t('settings.deleteAll')}
              </button>
            ) : (
              <div className="settings-delete-confirm" role="alert">
                <span>{t('settings.deleteConfirmPrompt')}</span>
                <div className="settings-row">
                  <button
                    type="button"
                    className="settings-btn settings-btn--danger"
                    onClick={() => void handleDeleteAll()}
                  >
                    {t('settings.deleteConfirmYes')}
                  </button>
                  <button
                    type="button"
                    className="settings-btn"
                    onClick={() => setConfirmDelete(false)}
                  >
                    {t('settings.deleteConfirmCancel')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </article>

        {/* System & License links */}
        <article className="settings-card settings-card--wide">
          <h3 className="settings-card__title">{t('settings.linksHeading')}</h3>
          <div className="settings-row">
            <button type="button" className="settings-btn" onClick={onOpenStatus}>
              {t('header.footerStatusLink')} (/status)
            </button>
            <button type="button" className="settings-btn" onClick={onOpenAttribution}>
              {t('header.footerAttributionLink')} (/attribution)
            </button>
          </div>
        </article>
      </div>
    </section>
  );
}

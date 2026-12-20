import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AgeBand,
  ChronicCondition,
  CommuteMode,
  DwellingType,
  FloorLevel,
  HeatingFuel,
  InsulationQuality,
  PersonalProfile,
} from '@aeolus/shared-types';
import { useAppStore } from '../store/useAppStore';
import './ProfileModal.css';

const AGE_BANDS: readonly AgeBand[] = ['under_5', '5_17', '18_64', '65_74', '75_plus'] as const;
const CHRONIC_OPTIONS: readonly ChronicCondition[] = [
  'asthma',
  'copd',
  'cardiovascular',
  'diabetes',
  'kidney',
] as const;
const DWELLING_TYPES: readonly DwellingType[] = [
  'apartment',
  'detached',
  'basement',
  'informal',
] as const;
const FLOOR_LEVELS: readonly FloorLevel[] = ['basement', 'ground', 'mid', 'top'] as const;
const INSULATION_LEVELS: readonly InsulationQuality[] = ['poor', 'average', 'good'] as const;
const HEATING_FUELS: readonly HeatingFuel[] = [
  'natural_gas',
  'electric',
  'district',
  'wood',
  'coal',
  'none',
] as const;
const COMMUTE_MODES: readonly CommuteMode[] = [
  'walk',
  'bike',
  'public_transit',
  'car',
  'remote',
] as const;

function createEmptyProfile(): PersonalProfile {
  return {
    id: `profile-${Date.now()}`,
    name: '',
    ageBand: '18_64',
    pregnancy: false,
    chronicConditions: [],
    thermoregulationMedication: false,
    mobilityLimit: false,
    outdoorWorkerOrAthlete: false,
    householdChildrenCount: 0,
    householdElderlyCount: 0,
    dwellingType: 'apartment',
    floorLevel: 'mid',
    hasAirConditioning: false,
    insulationQuality: 'average',
    canSealWindows: true,
    hasHepaPurifier: false,
    heatingFuel: 'natural_gas',
    hasVehicleAccess: false,
    hasBackupPower: false,
    dailyOutdoorHours: 2,
    commuteMode: 'public_transit',
  };
}

export function ProfileModal() {
  const { t } = useTranslation();
  const isOpen = useAppStore((s) => s.profileModalOpen);
  const editingProfileId = useAppStore((s) => s.editingProfileId);
  const profiles = useAppStore((s) => s.profiles);
  const activeProfileId = useAppStore((s) => s.activeProfileId);
  const closeProfileModal = useAppStore((s) => s.closeProfileModal);
  const upsertProfile = useAppStore((s) => s.upsertProfile);
  const removeProfile = useAppStore((s) => s.removeProfile);
  const setActiveProfileId = useAppStore((s) => s.setActiveProfileId);
  const setScoreMode = useAppStore((s) => s.setScoreMode);
  const dismissOnboarding = useAppStore((s) => s.dismissOnboarding);
  const addToast = useAppStore((s) => s.addToast);

  const titleId = useId();
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [draft, setDraft] = useState<PersonalProfile>(() => createEmptyProfile());

  useEffect(() => {
    if (!isOpen) return;
    setStep(0);
    const targetId = editingProfileId ?? activeProfileId;
    const existing = targetId ? profiles.find((p) => p.id === targetId) : undefined;
    if (existing) {
      setDraft({
        ...createEmptyProfile(),
        ...existing,
        chronicConditions: [...(existing.chronicConditions ?? [])],
      });
    } else {
      setDraft(createEmptyProfile());
    }
  }, [isOpen, editingProfileId, activeProfileId, profiles]);

  if (!isOpen) return null;

  const isExisting = Boolean(draft.id && profiles.some((p) => p.id === draft.id));

  const toggleCondition = (cond: ChronicCondition) => {
    setDraft((prev) => {
      const current = prev.chronicConditions ?? [];
      const next = current.includes(cond)
        ? current.filter((c) => c !== cond)
        : [...current, cond];
      return { ...prev, chronicConditions: next };
    });
  };

  const handleSave = async () => {
    const cleanName = (draft.name ?? '').trim() || (profiles.length === 0 ? 'Profil 1' : `Profil ${profiles.length + 1}`);
    await upsertProfile({ ...draft, name: cleanName });
    setScoreMode('personal');
    addToast({
      title: t('profile.savedToastTitle'),
      message: t('profile.savedToastBody', { name: cleanName }),
      tone: 'success',
    });
    closeProfileModal();
  };

  const handleDeleteCurrent = async () => {
    if (!draft.id) return;
    await removeProfile(draft.id);
    setDraft(createEmptyProfile());
  };

  const handleSkip = () => {
    dismissOnboarding();
    closeProfileModal();
  };

  return (
    <div
      className="profile-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeProfileModal();
      }}
    >
      <div
        className="profile-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className="profile-modal__header">
          <h2 id={titleId} className="profile-modal__title">
            {t('profile.modalTitle')}
          </h2>
          <button
            type="button"
            className="profile-modal__close"
            aria-label={t('profile.close')}
            onClick={closeProfileModal}
          >
            <span aria-hidden="true">✕</span>
          </button>
        </header>

        <p className="profile-modal__privacy" role="note">
          {t('profile.privacyNotice')}
        </p>

        {/* Multi-profile switcher */}
        <div className="profile-modal__profiles">
          {profiles.map((p) => {
            const selected = p.id === draft.id;
            return (
              <button
                key={p.id}
                type="button"
                className={`profile-modal__pill${selected ? ' profile-modal__pill--active' : ''}`}
                aria-pressed={selected}
                onClick={() => {
                  if (p.id) setActiveProfileId(p.id);
                  setDraft({
                    ...createEmptyProfile(),
                    ...p,
                    chronicConditions: [...(p.chronicConditions ?? [])],
                  });
                }}
              >
                {p.name || p.id}
              </button>
            );
          })}
          <button
            type="button"
            className="profile-modal__pill"
            onClick={() => {
              setDraft(createEmptyProfile());
              setStep(0);
            }}
          >
            {t('profile.newProfile')}
          </button>
        </div>

        {/* 3-Step Tabs */}
        <div className="profile-modal__steps" role="tablist">
          {([0, 1, 2] as const).map((idx) => (
            <button
              key={idx}
              type="button"
              role="tab"
              aria-selected={step === idx}
              className={`profile-modal__step${step === idx ? ' profile-modal__step--active' : ''}`}
              onClick={() => setStep(idx)}
            >
              {idx === 0
                ? t('profile.stepPerson')
                : idx === 1
                  ? t('profile.stepHome')
                  : t('profile.stepExposure')}
            </button>
          ))}
        </div>

        <div className="profile-modal__body">
          {step === 0 && (
            <div className="profile-form">
              <div className="profile-field">
                <label htmlFor="profile-name">{t('profile.nameLabel')}</label>
                <input
                  id="profile-name"
                  type="text"
                  className="profile-input"
                  placeholder={t('profile.namePlaceholder')}
                  value={draft.name ?? ''}
                  onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
                />
              </div>

              <div className="profile-field">
                <label htmlFor="profile-age">{t('profile.ageBandLabel')}</label>
                <select
                  id="profile-age"
                  className="profile-select"
                  value={draft.ageBand ?? '18_64'}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, ageBand: e.target.value as AgeBand }))
                  }
                >
                  {AGE_BANDS.map((band) => (
                    <option key={band} value={band}>
                      {t(`profile.age_${band}`)}
                    </option>
                  ))}
                </select>
              </div>

              <fieldset className="profile-fieldset">
                <legend>{t('profile.chronicHeading')}</legend>
                <div className="profile-checks">
                  {CHRONIC_OPTIONS.map((cond) => (
                    <label key={cond} className="profile-check">
                      <input
                        type="checkbox"
                        checked={(draft.chronicConditions ?? []).includes(cond)}
                        onChange={() => toggleCondition(cond)}
                      />
                      <span>{t(`profile.cond_${cond}`)}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="profile-checks">
                <label className="profile-check">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.pregnancy)}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, pregnancy: e.target.checked }))
                    }
                  />
                  <span>{t('profile.pregnancyLabel')}</span>
                </label>

                <label className="profile-check">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.thermoregulationMedication)}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        thermoregulationMedication: e.target.checked,
                      }))
                    }
                  />
                  <span>{t('profile.thermoMedLabel')}</span>
                </label>

                <label className="profile-check">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.mobilityLimit)}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, mobilityLimit: e.target.checked }))
                    }
                  />
                  <span>{t('profile.mobilityLabel')}</span>
                </label>

                <label className="profile-check">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.outdoorWorkerOrAthlete)}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, outdoorWorkerOrAthlete: e.target.checked }))
                    }
                  />
                  <span>{t('profile.outdoorWorkerLabel')}</span>
                </label>
              </div>

              <div className="profile-row-2">
                <div className="profile-field">
                  <label htmlFor="profile-children">{t('profile.householdChildrenLabel')}</label>
                  <input
                    id="profile-children"
                    type="number"
                    min={0}
                    max={15}
                    className="profile-input tabular-nums"
                    value={draft.householdChildrenCount ?? 0}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        householdChildrenCount: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                  />
                </div>
                <div className="profile-field">
                  <label htmlFor="profile-elderly">{t('profile.householdElderlyLabel')}</label>
                  <input
                    id="profile-elderly"
                    type="number"
                    min={0}
                    max={15}
                    className="profile-input tabular-nums"
                    value={draft.householdElderlyCount ?? 0}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        householdElderlyCount: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                  />
                </div>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="profile-form">
              <div className="profile-row-2">
                <div className="profile-field">
                  <label htmlFor="profile-dwelling">{t('profile.dwellingTypeLabel')}</label>
                  <select
                    id="profile-dwelling"
                    className="profile-select"
                    value={draft.dwellingType ?? 'apartment'}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        dwellingType: e.target.value as DwellingType,
                      }))
                    }
                  >
                    {DWELLING_TYPES.map((dw) => (
                      <option key={dw} value={dw}>
                        {t(`profile.dwelling_${dw}`)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="profile-field">
                  <label htmlFor="profile-floor">{t('profile.floorLevelLabel')}</label>
                  <select
                    id="profile-floor"
                    className="profile-select"
                    value={String(draft.floorLevel ?? 'mid')}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, floorLevel: e.target.value as FloorLevel }))
                    }
                  >
                    {FLOOR_LEVELS.map((fl) => (
                      <option key={fl} value={fl}>
                        {t(`profile.floor_${fl}`)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="profile-row-2">
                <div className="profile-field">
                  <label htmlFor="profile-insulation">{t('profile.insulationLabel')}</label>
                  <select
                    id="profile-insulation"
                    className="profile-select"
                    value={draft.insulationQuality ?? 'average'}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        insulationQuality: e.target.value as InsulationQuality,
                      }))
                    }
                  >
                    {INSULATION_LEVELS.map((ins) => (
                      <option key={ins} value={ins}>
                        {t(`profile.insulation_${ins}`)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="profile-field">
                  <label htmlFor="profile-fuel">{t('profile.heatingFuelLabel')}</label>
                  <select
                    id="profile-fuel"
                    className="profile-select"
                    value={draft.heatingFuel ?? 'natural_gas'}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        heatingFuel: e.target.value as HeatingFuel,
                      }))
                    }
                  >
                    {HEATING_FUELS.map((fuel) => (
                      <option key={fuel} value={fuel}>
                        {t(`profile.fuel_${fuel}`)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {(draft.heatingFuel === 'wood' || draft.heatingFuel === 'coal') && (
                <p className="profile-modal__warn" role="status">
                  {t('profile.solidFuelNote')}
                </p>
              )}

              <div className="profile-checks">
                <label className="profile-check">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.hasAirConditioning)}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, hasAirConditioning: e.target.checked }))
                    }
                  />
                  <span>{t('profile.acLabel')}</span>
                </label>

                <label className="profile-check">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.hasHepaPurifier)}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, hasHepaPurifier: e.target.checked }))
                    }
                  />
                  <span>{t('profile.hepaLabel')}</span>
                </label>

                <label className="profile-check">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.canSealWindows)}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, canSealWindows: e.target.checked }))
                    }
                  />
                  <span>{t('profile.sealWindowsLabel')}</span>
                </label>

                <label className="profile-check">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.hasVehicleAccess)}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, hasVehicleAccess: e.target.checked }))
                    }
                  />
                  <span>{t('profile.vehicleLabel')}</span>
                </label>

                <label className="profile-check">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.hasBackupPower)}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, hasBackupPower: e.target.checked }))
                    }
                  />
                  <span>{t('profile.backupPowerLabel')}</span>
                </label>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="profile-form">
              <div className="profile-field">
                <label htmlFor="profile-outdoor-hours">{t('profile.dailyOutdoorLabel')}</label>
                <input
                  id="profile-outdoor-hours"
                  type="number"
                  min={0}
                  max={24}
                  step={0.5}
                  className="profile-input tabular-nums"
                  value={draft.dailyOutdoorHours ?? 2}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      dailyOutdoorHours: Math.max(0, Math.min(24, Number(e.target.value) || 0)),
                    }))
                  }
                />
              </div>

              <div className="profile-field">
                <label htmlFor="profile-commute">{t('profile.commuteModeLabel')}</label>
                <select
                  id="profile-commute"
                  className="profile-select"
                  value={draft.commuteMode ?? 'public_transit'}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      commuteMode: e.target.value as CommuteMode,
                    }))
                  }
                >
                  {COMMUTE_MODES.map((cm) => (
                    <option key={cm} value={cm}>
                      {t(`profile.commute_${cm}`)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </div>

        <footer className="profile-modal__footer">
          <div className="profile-modal__footer-left">
            {isExisting ? (
              <button
                type="button"
                className="profile-btn profile-btn--danger"
                onClick={() => void handleDeleteCurrent()}
              >
                {t('profile.deleteProfile')}
              </button>
            ) : (
              <button type="button" className="profile-btn" onClick={handleSkip}>
                {t('profile.skipWizard')}
              </button>
            )}
          </div>

          <div className="profile-modal__footer-right">
            {step > 0 && (
              <button
                type="button"
                className="profile-btn"
                onClick={() => setStep((prev) => (prev === 2 ? 1 : 0))}
              >
                {t('profile.prevStep')}
              </button>
            )}
            {step < 2 ? (
              <button
                type="button"
                className="profile-btn profile-btn--primary"
                onClick={() => setStep((prev) => (prev === 0 ? 1 : 2))}
              >
                {t('profile.nextStep')}
              </button>
            ) : (
              <button
                type="button"
                className="profile-btn profile-btn--primary"
                onClick={() => void handleSave()}
              >
                {t('profile.saveProfile')}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}

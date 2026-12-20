import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  quantizeCoord,
  type AdminUnitDetailResponse,
  type CrossCheckSummary,
  type DetailMode,
  type HazardId,
  type HazardScoreDriver,
  type LanguageCode,
  type OverallRiskResult,
  type PersonalProfile,
  type PointHazardResponse,
  type PoisResponse,
  type SavedPlaceCategory,
  type Tier1ContextResponse,
  type UnitSystem,
  type WarningSeverity,
} from '@aeolus/shared-types';
import { extractHazardSeries } from '../hooks/useHazardData';
import { formatDistance, formatMetricValue } from '../lib/units';
import { useAppStore, type SelectedPoint } from '../store/useAppStore';
import { EmptyState } from './EmptyState';
import { HazardCard, type HazardDriver } from './HazardCard';
import { ScoreRing } from './ScoreRing';
import { Skeleton } from './Skeleton';
import './PlaceDetailDrawer.css';

const HAZARD_IDS: readonly HazardId[] = ['heat', 'flood', 'air', 'storm'] as const;

const METRIC_LABELS: Record<string, { tr: string; en: string }> = {
  utciC: { tr: 'UTCI Hissedilen Isı', en: 'UTCI Thermal Stress' },
  wbgtC: { tr: 'WBGT (Gölge)', en: 'Shade WBGT' },
  temperatureC: { tr: 'Hava Sıcaklığı', en: 'Air Temperature' },
  apparentTemperatureC: { tr: 'Hissedilen Sıcaklık', en: 'Apparent Temperature' },
  minNightTemperatureC: { tr: 'Gece Minimum Sıcaklık', en: 'Overnight Minimum' },
  consecutiveHotDays: { tr: 'Ardışık Sıcak Gün', en: 'Consecutive Hot Days' },
  climatologyPercentile: { tr: 'ERA5 Persentil Anomalisi', en: 'ERA5 Climatology Percentile' },
  rain1hMm: { tr: '1 Saatlik Yağış', en: '1h Precipitation' },
  rain3hMm: { tr: '3 Saatlik Yağış', en: '3h Precipitation' },
  rain6hMm: { tr: '6 Saatlik Yağış', en: '6h Precipitation' },
  rain24hMm: { tr: '24 Saatlik Yağış', en: '24h Precipitation' },
  rain72hMm: { tr: '72 Saatlik Yağış', en: '72h Precipitation' },
  soilMoistureIndex: { tr: 'Toprak Nemi', en: 'Soil Moisture' },
  riverDischargeM3s: { tr: 'Nehir Debisi (GloFAS)', en: 'River Discharge (GloFAS)' },
  riverReturnPeriodYears: { tr: 'Taşkın Dönüş Periyodu', en: 'Return Period' },
  pm25UgM3: { tr: 'PM2.5 (Anlık)', en: 'PM2.5 (Current)' },
  pm25Mean24hUgM3: { tr: 'PM2.5 (24s Ortalama)', en: 'PM2.5 (24h Mean)' },
  pm10UgM3: { tr: 'PM10', en: 'PM10' },
  ozoneUgM3: { tr: 'Yüzey Ozon (O₃)', en: 'Surface Ozone (O₃)' },
  no2UgM3: { tr: 'Azot Dioksit (NO₂)', en: 'Nitrogen Dioxide (NO₂)' },
  aod550: { tr: 'Aerosol Optik Derinlik', en: 'Aerosol Optical Depth' },
  firmsHotspots50km: { tr: 'Yakın Yangın Sıcak Noktası (FIRMS)', en: 'Nearby Wildfire Hotspots (FIRMS)' },
  windGustKmh: { tr: 'Rüzgar Hamlesi', en: 'Wind Gust' },
  sustainedWindKmh: { tr: 'Sürekli Rüzgar', en: 'Sustained Wind' },
  capeJKg: { tr: 'CAPE Konvektif Enerji', en: 'Convective Energy (CAPE)' },
  bulkShear06Ms: { tr: '0–6 km Rüzgar Kırılması', en: '0–6 km Bulk Shear' },
  liftedIndexC: { tr: 'Kaldırma İndeksi (LI)', en: 'Lifted Index (LI)' },
  cinJKg: { tr: 'Konvektif İnhibisyon (CIN)', en: 'Convective Inhibition (CIN)' },
  freezingLevelHeightM: { tr: 'Donma Seviyesi', en: 'Freezing Level Height' },
};

function formatDriver(
  driver: HazardScoreDriver,
  unitSystem: UnitSystem,
  lang: LanguageCode
): HazardDriver {
  const mapped = METRIC_LABELS[driver.metric];
  const label = mapped ? mapped[lang] : driver.metric;
  const valStr = formatMetricValue(driver.value, driver.unit, unitSystem, lang);
  const weight =
    typeof driver.contribution === 'number' && Number.isFinite(driver.contribution)
      ? `+${Math.round(driver.contribution)}`
      : undefined;
  return { label, value: valStr, weight };
}

function formatUpdatedAt(iso: string | null | undefined, lang: LanguageCode): string {
  if (!iso) return '—';
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return date.toLocaleTimeString(lang === 'tr' ? 'tr-TR' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatDateTime(iso: string | null | undefined, lang: LanguageCode): string {
  if (!iso) return '—';
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return date.toLocaleString(lang === 'tr' ? 'tr-TR' : 'en-US', {
      dateStyle: 'short',
      timeStyle: 'short',
    });
  } catch {
    return iso;
  }
}

const CROSS_CHECK_PROVIDER_LABELS: Record<CrossCheckSummary['provider'], string> = {
  geos5: 'NASA GEOS-5 FP',
  gfs: 'NOAA GFS',
  met_no: 'MET Norway (ECMWF)',
  sensor_community: 'Sensor.Community',
  mgm: 'MGM',
  owm: 'OpenWeatherMap',
  openaq: 'OpenAQ v3',
};

function formatCrossChecks(
  crossChecks: readonly CrossCheckSummary[] | undefined,
  t: (key: string, opts?: Record<string, unknown>) => string
): string[] {
  if (!crossChecks || crossChecks.length === 0) return [];
  return crossChecks
    .filter((cc) => cc.status !== 'unconfigured')
    .map((cc) => {
      const provider = CROSS_CHECK_PROVIDER_LABELS[cc.provider] ?? cc.provider.toUpperCase();
      if (cc.status === 'agreed') return t('hazardCard.crossCheckAgreed', { provider });
      if (cc.status === 'disagreed') {
        const extra = cc.notes.length > 0 ? ` (${cc.notes.join('; ')})` : '';
        return `${t('hazardCard.crossCheckDisagreed', { provider })}${extra}`;
      }
      return t('hazardCard.crossCheckUnavailable', { provider });
    });
}

function severityToneClass(severity: WarningSeverity): string {
  if (severity === 'red') return 'place-drawer__warning--red';
  if (severity === 'orange') return 'place-drawer__warning--orange';
  return 'place-drawer__warning--yellow';
}

export interface PlaceDetailDrawerProps {
  unitDetail: AdminUnitDetailResponse | null;
  isLoadingUnit: boolean;
  selectedPoint: SelectedPoint | null;
  pointHazard: PointHazardResponse | null;
  evaluation: OverallRiskResult | null;
  isLoadingHazard: boolean;
  isHazardError: boolean;
  isOfflineFallback: boolean;
  offlineSnapshotAt: string | null;
  tier1Context: Tier1ContextResponse | null;
  poisData: PoisResponse | null;
  detailMode: DetailMode;
  unitSystem: UnitSystem;
  activeProfile: PersonalProfile | null;
  isSaved: boolean;
  onSavePlace: (category: SavedPlaceCategory) => void;
  onToggleDetailMode: () => void;
  onOpenStatus: () => void;
  onOpenProfile: () => void;
  onRetryHazard: () => void;
  onQuickJumpUnitId: (unitId: string) => void;
  onBrowseChildren: () => void;
}

export function PlaceDetailDrawer({
  unitDetail,
  isLoadingUnit,
  selectedPoint,
  pointHazard,
  evaluation,
  isLoadingHazard,
  isHazardError,
  isOfflineFallback,
  offlineSnapshotAt,
  tier1Context,
  poisData,
  detailMode,
  unitSystem,
  activeProfile,
  isSaved,
  onSavePlace,
  onToggleDetailMode,
  onOpenStatus,
  onOpenProfile,
  onRetryHazard,
  onQuickJumpUnitId,
  onBrowseChildren,
}: PlaceDetailDrawerProps) {
  const { t } = useTranslation();
  const language = useAppStore((s) => s.language);
  const activeHazard = useAppStore((s) => s.activeHazard);
  const horizon = useAppStore((s) => s.horizon);
  const scoreMode = useAppStore((s) => s.scoreMode);
  const [saveCategory, setSaveCategory] = useState<SavedPlaceCategory>('home');

  const isExpert = detailMode === 'expert';

  if (isLoadingUnit && !unitDetail && !selectedPoint) {
    return (
      <div className="place-drawer">
        <Skeleton variant="ring" label={t('placeDrawer.loadingUnit')} />
        <Skeleton variant="card" />
      </div>
    );
  }

  const unit = unitDetail?.unit ?? null;
  const ancestors = unitDetail?.ancestors ?? [];
  const childrenCount = unitDetail?.childrenCount ?? 0;
  const hasLocation = Boolean(unit || selectedPoint);

  const repSnapped = unit ? quantizeCoord(unit.repPoint[1], unit.repPoint[0]) : null;

  const tierLabel = unit
    ? unit.tier === 1
      ? t('placeDrawer.tier1Badge')
      : unit.tier === 2
        ? t('placeDrawer.tier2Badge')
        : t('placeDrawer.tier3Badge')
    : null;

  const displayName = selectedPoint
    ? selectedPoint.label ?? t('placeDrawer.quantizedPointTitle')
    : unit
      ? language === 'tr'
        ? unit.nameTr || unit.name
        : unit.nameEn || unit.name
      : t('placeDrawer.worldTitle');

  const pathLabel =
    unit && ancestors.length > 0
      ? ancestors
          .map((a) => (language === 'tr' ? a.nameTr || a.name : a.nameEn || a.name))
          .join(' › ')
      : null;

  const heroHazardResult =
    evaluation && activeHazard !== 'overall' ? evaluation.hazards[activeHazard] : null;
  const heroScore =
    activeHazard === 'overall'
      ? (evaluation?.overallScore ?? null)
      : (heroHazardResult?.score ?? null);
  const heroLevel =
    activeHazard === 'overall'
      ? (evaluation?.overallLevel ?? undefined)
      : (heroHazardResult?.level ?? undefined);
  const heroAvailability =
    activeHazard === 'overall'
      ? evaluation && evaluation.overallScore !== null
        ? 'available'
        : 'unavailable'
      : (heroHazardResult?.availability ??
        (activeHazard === 'air' && horizon === '+7d' ? 'unavailable_at_horizon' : 'unavailable'));

  const era5Badge = evaluation?.hazards.heat.climatologyBadge ?? null;
  const crossCheckNotes = formatCrossChecks(pointHazard?.crossChecks, t);
  const hasDisagreement = Boolean(pointHazard?.qualityFlags.includes('source_disagreement'));

  const compoundPairsLabel =
    evaluation?.compoundPairs && evaluation.compoundPairs.length > 0
      ? evaluation.compoundPairs
          .map(([a, b]) => `${t(`hazards.${a}`)} + ${t(`hazards.${b}`)}`)
          .join(', ')
      : '';

  const visiblePois = (poisData?.items ?? []).slice(0, isExpert ? 8 : 4);

  return (
    <div className="place-drawer" data-detail-mode={detailMode}>
      <div className="place-drawer__summary">
        <div className="place-drawer__title-block">
          <div className="place-drawer__badges">
            {unit && (
              <span className="place-drawer__pill">
                {unit.localizedLevelLabel[language] || unit.localizedLevelLabel.en}
              </span>
            )}
            {tierLabel && (
              <span className="place-drawer__pill place-drawer__pill--tier">{tierLabel}</span>
            )}
            {isExpert && unit && (
              <span className="place-drawer__pill tabular-nums">{unit.unitId}</span>
            )}
            {selectedPoint && (
              <span className="place-drawer__pill place-drawer__pill--tier">
                {t('placeDrawer.quantizedPointBadge')}
              </span>
            )}
          </div>
          <h3 className="place-drawer__name">{displayName}</h3>
          {pathLabel && <p className="place-drawer__path">{pathLabel}</p>}
          {!hasLocation && <p className="place-drawer__path">{t('placeDrawer.worldSubtitle')}</p>}
        </div>

        {/* Save place bar */}
        {hasLocation && (
          <div className="place-drawer__save-row">
            {isSaved ? (
              <span className="place-drawer__saved-pill">{t('savedPlaces.savedBadge')}</span>
            ) : (
              <>
                <select
                  aria-label={t('savedPlaces.saveCurrent')}
                  className="place-drawer__save-select"
                  value={saveCategory}
                  onChange={(e) => setSaveCategory(e.target.value as SavedPlaceCategory)}
                >
                  <option value="home">{t('savedPlaces.categoryHome')}</option>
                  <option value="work">{t('savedPlaces.categoryWork')}</option>
                  <option value="school">{t('savedPlaces.categorySchool')}</option>
                  <option value="other">{t('savedPlaces.categoryOther')}</option>
                </select>
                <button
                  type="button"
                  className="place-drawer__save-btn"
                  onClick={() => onSavePlace(saveCategory)}
                >
                  {t('savedPlaces.saveCurrent')}
                </button>
              </>
            )}
          </div>
        )}

        {/* Active Personal Profile callout */}
        {scoreMode === 'personal' && (
          <div className="place-drawer__profile-bar">
            {activeProfile ? (
              <span className="place-drawer__profile-badge">
                {t('profile.activeProfileBadge', { name: activeProfile.name || activeProfile.id })}
              </span>
            ) : (
              <button type="button" className="place-drawer__chip-btn" onClick={onOpenProfile}>
                {t('profile.noProfileHint')}
              </button>
            )}
          </div>
        )}

        {isExpert && selectedPoint && (
          <div className="place-drawer__coords">
            <span className="place-drawer__coords-val tabular-nums">
              {selectedPoint.snappedLat.toFixed(4)}°, {selectedPoint.snappedLon.toFixed(4)}°
            </span>
            <p className="place-drawer__privacy-note">
              {t('placeDrawer.quantizedPrivacyNote', { cellId: selectedPoint.cellId })}
            </p>
          </div>
        )}

        {isExpert && !selectedPoint && unit && repSnapped && (
          <dl className="place-drawer__meta-grid">
            <div className="place-drawer__meta-row">
              <dt>{t('placeDrawer.repPointLabel')}</dt>
              <dd className="tabular-nums">
                {repSnapped.lat.toFixed(3)}°, {repSnapped.lon.toFixed(3)}° (
                {unit.repPointSource === 'urban_center'
                  ? t('placeDrawer.repPointUrban')
                  : t('placeDrawer.repPointPolylabel')}
                )
              </dd>
            </div>
          </dl>
        )}

        {!hasLocation && (
          <div className="place-drawer__quick-jump">
            <p className="place-drawer__quick-label">{t('placeDrawer.quickJumpHeading')}</p>
            <div className="place-drawer__quick-btns">
              <button
                type="button"
                className="place-drawer__chip-btn"
                onClick={() => onQuickJumpUnitId('TR')}
              >
                {t('placeDrawer.quickJumpTurkey')}
              </button>
              <button
                type="button"
                className="place-drawer__chip-btn"
                onClick={() => onQuickJumpUnitId('TR:06')}
              >
                {t('placeDrawer.quickJumpAnkara')}
              </button>
              <button
                type="button"
                className="place-drawer__chip-btn"
                onClick={() => onQuickJumpUnitId('TR:06:cankaya')}
              >
                {t('placeDrawer.quickJumpCankaya')}
              </button>
            </div>
          </div>
        )}

        {unit && (unit.hasChildren || childrenCount > 0) && (
          <button
            type="button"
            className="place-drawer__children-btn"
            onClick={onBrowseChildren}
          >
            {t('placeDrawer.browseChildren', { count: childrenCount })}
          </button>
        )}
      </div>

      {isOfflineFallback && offlineSnapshotAt && (
        <p className="place-drawer__offline-badge" role="status">
          {t('offline.snapshotBadge', { time: formatDateTime(offlineSnapshotAt, language) })}
        </p>
      )}

      {!hasLocation ? (
        <EmptyState
          variant="empty"
          title={t('placeDrawer.selectPlacePromptTitle')}
          description={t('placeDrawer.selectPlacePromptBody')}
        />
      ) : isLoadingHazard && !evaluation ? (
        <div className="place-drawer__loading">
          <Skeleton variant="ring" label={t('placeDrawer.loadingHazard')} />
          <Skeleton variant="card" />
          <Skeleton variant="card" />
        </div>
      ) : isHazardError && !evaluation ? (
        <EmptyState
          variant="error"
          title={t('placeDrawer.hazardErrorTitle')}
          description={t('placeDrawer.hazardErrorBody')}
          actionLabel={t('placeDrawer.retry')}
          onAction={onRetryHazard}
        />
      ) : (
        <>
          {/* Overall ScoreRing + Dominant Hazard + Compound Bump + ERA5 Context */}
          <div className="place-drawer__hero">
            <ScoreRing
              score={heroScore}
              level={heroLevel}
              availability={heroAvailability}
              label={activeHazard === 'overall' ? t('hazards.overall') : t(`hazards.${activeHazard}`)}
              subtitle={
                scoreMode === 'general'
                  ? t('scoreRing.generalSubtitle')
                  : t('scoreRing.personalSubtitle')
              }
              size="md"
            />

            {evaluation?.dominantHazard && (
              <p className="place-drawer__dominant">
                {t('placeDrawer.dominantHazard', {
                  hazard: t(`hazards.${evaluation.dominantHazard}`),
                })}
              </p>
            )}

            {isExpert && evaluation && evaluation.compoundBump > 0 && (
              <p className="place-drawer__compound" role="status">
                {t('placeDrawer.compoundBump', {
                  points: Math.round(evaluation.compoundBump),
                  pairs: compoundPairsLabel,
                })}
              </p>
            )}

            {isExpert && era5Badge && (
              <p className="place-drawer__era5-badge" role="status">
                {era5Badge === 'p99'
                  ? t('placeDrawer.era5BadgeP99')
                  : era5Badge === 'p95'
                    ? t('placeDrawer.era5BadgeP95')
                    : t('placeDrawer.era5BadgeP90')}
              </p>
            )}
          </div>

          {/* 3-State Official Warning Banner */}
          {evaluation && (
            <section
              className={`place-drawer__warning-box${
                evaluation.warningState === 'active'
                  ? ' place-drawer__warning-box--active'
                  : evaluation.warningState === 'unsupported_region'
                    ? ' place-drawer__warning-box--unsupported'
                    : ' place-drawer__warning-box--none'
              }`}
              aria-label={t('placeDrawer.warnings.activeHeading')}
              data-warning-state={evaluation.warningState}
            >
              {evaluation.warningState === 'active' && evaluation.warnings.length > 0 ? (
                <div className="place-drawer__warning-list">
                  <p className="place-drawer__warning-heading">
                    {t('placeDrawer.warnings.activeHeading')}
                  </p>
                  {evaluation.warnings.map((warn) => (
                    <div
                      key={warn.id}
                      className={`place-drawer__warning-item ${severityToneClass(warn.severity)}`}
                      role="alert"
                    >
                      <div className="place-drawer__warning-top">
                        <strong>{warn.title}</strong>
                        <span className="place-drawer__warning-source">{warn.source}</span>
                      </div>
                      {warn.description && (
                        <p className="place-drawer__warning-desc">{warn.description}</p>
                      )}
                      <p className="place-drawer__warning-meta">
                        {t('placeDrawer.warnings.validUntil', {
                          expiresAt: formatUpdatedAt(warn.expiresAt, language),
                        })}
                      </p>
                    </div>
                  ))}
                </div>
              ) : evaluation.warningState === 'unsupported_region' ? (
                <p className="place-drawer__warning-note" role="status">
                  {t('placeDrawer.warnings.unsupportedRegion')}
                </p>
              ) : (
                <p className="place-drawer__warning-note" role="status">
                  {t('placeDrawer.warnings.noneActive')}
                </p>
              )}
            </section>
          )}

          {isExpert && pointHazard?.stale && (
            <p className="place-drawer__quality-note" role="status">
              {t('placeDrawer.staleNotice')}
            </p>
          )}

          {isExpert && hasDisagreement && (
            <p className="place-drawer__quality-note" role="status">
              {t('placeDrawer.disagreementNotice')}
            </p>
          )}

          {/* 4 Live Hazard Cards */}
          <div className="place-drawer__cards">
            {HAZARD_IDS.map((hazardId) => {
              const result = evaluation?.hazards[hazardId];
              const availability =
                result?.availability ??
                (hazardId === 'air' && horizon === '+7d' ? 'unavailable_at_horizon' : 'unavailable');
              const isAirAt7d = hazardId === 'air' && availability === 'unavailable_at_horizon';
              const trend =
                availability === 'available'
                  ? extractHazardSeries(pointHazard?.series, hazardId)
                  : [];

              return (
                <HazardCard
                  key={hazardId}
                  hazardId={hazardId}
                  score={result?.score ?? null}
                  level={result?.level ?? undefined}
                  availability={availability}
                  unavailableReason={isAirAt7d ? t('availability.airAt7dReason') : undefined}
                  confidence={result?.confidence ?? null}
                  sourceLabel={
                    result && result.sources.length > 0
                      ? result.sources.join(', ')
                      : pointHazard && pointHazard.sources.length > 0
                        ? pointHazard.sources.join(', ')
                        : '—'
                  }
                  freshnessLabel={formatUpdatedAt(
                    result?.updatedAt ?? pointHazard?.fetchedAt,
                    language
                  )}
                  trend={trend}
                  drivers={(result?.drivers ?? []).map((d) =>
                    formatDriver(d, unitSystem, language)
                  )}
                  missingInputs={result?.missingInputs ?? []}
                  uncertaintyBand={result?.uncertaintyBand}
                  crossCheckNotes={crossCheckNotes}
                  caveats={result?.caveats ?? []}
                  advice={result?.advice ?? []}
                  epaAqi={result?.epaAqi}
                  whoRatio={result?.whoRatio}
                  camsDomain={
                    hazardId === 'air' ? pointHazard?.hazards.air?.camsDomain : undefined
                  }
                  warningFloorApplied={result?.warningFloorApplied}
                  statusTag={
                    pointHazard?.stale ? t('hazardCard.staleTag') : t('hazardCard.liveTag')
                  }
                  detailMode={detailMode}
                  isHighlighted={activeHazard === hazardId}
                />
              );
            })}
          </div>

          {/* Nearest Cooling / Clean-Air / Shelter POIs (M6) */}
          <section className="place-drawer__pois" aria-label={t('placeDrawer.poisHeading')}>
            <h4 className="place-drawer__section-heading">{t('placeDrawer.poisHeading')}</h4>
            {visiblePois.length > 0 ? (
              <ul className="place-drawer__poi-list">
                {visiblePois.map((poi) => (
                  <li key={poi.id} className="place-drawer__poi-item">
                    <div className="place-drawer__poi-main">
                      <span className="place-drawer__poi-name">{poi.name}</span>
                      <span className="place-drawer__poi-cat">
                        {t(`placeDrawer.poi_${poi.category}`)}
                      </span>
                    </div>
                    <span className="place-drawer__poi-dist tabular-nums">
                      {formatDistance(poi.distanceM, unitSystem, language)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="place-drawer__poi-empty">
                {poisData?.availability === 'unavailable'
                  ? t('placeDrawer.poisUnavailable')
                  : t('placeDrawer.poisEmpty')}
              </p>
            )}
          </section>

          {/* Tier-1 Context Diagnostics (Expert Mode or outside Tier 1 honest note) */}
          {tier1Context && (
            <section
              className="place-drawer__tier1"
              aria-label={t('placeDrawer.tier1ContextHeading')}
              data-tier1-availability={tier1Context.availability}
            >
              <h4 className="place-drawer__section-heading">
                {t('placeDrawer.tier1ContextHeading')}
              </h4>
              {tier1Context.availability === 'unavailable_outside_tier1' ||
              !tier1Context.insideTier1 ? (
                <p className="place-drawer__poi-empty">{t('placeDrawer.tier1OutsideNotice')}</p>
              ) : isExpert ? (
                <dl className="place-drawer__tier1-grid">
                  <div>
                    <dt>{t('placeDrawer.tier1Elevation')}</dt>
                    <dd className="tabular-nums">
                      {formatDistance(tier1Context.elevationM, unitSystem, language)}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('placeDrawer.tier1Slope')}</dt>
                    <dd className="tabular-nums">
                      {tier1Context.slopePct != null ? `${tier1Context.slopePct.toFixed(1)}%` : '—'}
                    </dd>
                  </div>
                  {tier1Context.imperviousFraction != null && (
                    <div>
                      <dt>{t('placeDrawer.tier1Impervious')}</dt>
                      <dd className="tabular-nums">
                        {`${Math.round(tier1Context.imperviousFraction * 100)}%`}
                      </dd>
                    </div>
                  )}
                  {tier1Context.greenFraction != null && (
                    <div>
                      <dt>{t('placeDrawer.tier1Green')}</dt>
                      <dd className="tabular-nums">
                        {`${Math.round(tier1Context.greenFraction * 100)}%`}
                      </dd>
                    </div>
                  )}
                  {tier1Context.lstAnomalyC != null && (
                    <div>
                      <dt>{t('placeDrawer.tier1LstAnomaly')}</dt>
                      <dd className="tabular-nums">
                        {`${tier1Context.lstAnomalyC >= 0 ? '+' : ''}${tier1Context.lstAnomalyC.toFixed(1)} °C`}
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>{t('placeDrawer.tier1WaterDist')}</dt>
                    <dd className="tabular-nums">
                      {formatDistance(tier1Context.distanceToWaterM, unitSystem, language)}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('placeDrawer.tier1RoadDist')}</dt>
                    <dd className="tabular-nums">
                      {formatDistance(tier1Context.distanceToMajorRoadM, unitSystem, language)}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('placeDrawer.tier1Updated')}</dt>
                    <dd className="tabular-nums">
                      {formatDateTime(tier1Context.generatedAt, language)}
                    </dd>
                  </div>
                </dl>
              ) : null}
            </section>
          )}

          {/* Regular <-> Expert mode switch affordance + /status diagnostics link */}
          <div className="place-drawer__mode-footer">
            <button
              type="button"
              className="place-drawer__mode-btn"
              onClick={onToggleDetailMode}
            >
              {isExpert ? t('placeDrawer.switchToRegular') : t('placeDrawer.switchToExpert')}
            </button>
            {isExpert && (
              <button
                type="button"
                className="place-drawer__chip-btn"
                onClick={onOpenStatus}
              >
                {t('placeDrawer.openStatus')}
              </button>
            )}
          </div>
        </>
      )}

      {/* Persistent Emergency Disclaimer inside Drawer */}
      <p className="place-drawer__disclaimer">
        {evaluation?.disclaimer || t('disclaimer.emergency')}
      </p>
    </div>
  );
}

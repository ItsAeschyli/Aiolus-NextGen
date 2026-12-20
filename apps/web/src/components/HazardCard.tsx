import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  ConfidenceLevel,
  DataAvailability,
  DetailMode,
  HazardId,
  RiskLevel,
  WarningSeverity,
} from '@aiolus/shared-types';
import { scoreToRiskLevel } from '@aiolus/scoring';
import { RiskShapeIcon } from './RiskShapeIcon';
import { Sparkline } from './Sparkline';
import './HazardCard.css';

export interface HazardDriver {
  label: string;
  value: string;
  weight?: string;
}

export interface HazardCardProps {
  hazardId: HazardId;
  score: number | null;
  level?: RiskLevel;
  availability?: DataAvailability;
  unavailableReason?: string;
  confidence?: ConfidenceLevel | null;
  sourceLabel: string;
  freshnessLabel: string;
  trend?: readonly number[];
  drivers?: readonly HazardDriver[];
  missingInputs?: readonly string[];
  uncertaintyBand?: number;
  crossCheckNotes?: readonly string[];
  caveats?: readonly string[];
  advice?: readonly string[];
  epaAqi?: number | null;
  whoRatio?: number | null;
  camsDomain?: 'cams_europe' | 'cams_global';
  warningFloorApplied?: WarningSeverity;
  statusTag?: string;
  detailMode?: DetailMode;
  isHighlighted?: boolean;
  defaultExpanded?: boolean;
}

export function HazardCard({
  hazardId,
  score,
  level,
  availability = 'available',
  unavailableReason,
  confidence,
  sourceLabel,
  freshnessLabel,
  trend = [],
  drivers = [],
  missingInputs = [],
  uncertaintyBand,
  crossCheckNotes = [],
  caveats = [],
  advice = [],
  epaAqi,
  whoRatio,
  camsDomain,
  warningFloorApplied,
  statusTag,
  detailMode = 'expert',
  isHighlighted = false,
  defaultExpanded = false,
}: HazardCardProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const detailsId = useId();

  const isExpert = detailMode === 'expert';
  const isUnavailable = availability !== 'available' || score === null;
  const clampedScore = isUnavailable ? null : Math.max(0, Math.min(100, Math.round(score)));
  const resolvedLevel: RiskLevel | 'unavailable' =
    isUnavailable || clampedScore === null
      ? 'unavailable'
      : (level ?? scoreToRiskLevel(clampedScore));

  const hazardTitle = t(`hazards.${hazardId}`);
  const levelLabel = isUnavailable
    ? t(`availability.${availability}`)
    : t(`riskLevels.${resolvedLevel}`);

  const trendAria =
    !isUnavailable && trend.length >= 2
      ? t('hazardCard.trendLabel', {
          hazard: hazardTitle,
          min: Math.min(...trend).toFixed(1),
          max: Math.max(...trend).toFixed(1),
          current: (trend.at(-1) ?? clampedScore ?? 0).toFixed(1),
        })
      : t('hazardCard.trendUnavailable', { hazard: hazardTitle });

  const severityLabel =
    warningFloorApplied === 'red'
      ? t('placeDrawer.warnings.severityRed')
      : warningFloorApplied === 'orange'
        ? t('placeDrawer.warnings.severityOrange')
        : warningFloorApplied === 'yellow'
          ? t('placeDrawer.warnings.severityYellow')
          : null;

  const topRecommendation = advice[0] ?? null;

  return (
    <article
      className={`hazard-card hazard-card--level-${resolvedLevel}${isHighlighted ? ' hazard-card--highlighted' : ''}`}
      data-hazard={hazardId}
      data-availability={availability}
      data-detail-mode={detailMode}
    >
      <div className="hazard-card__top">
        <div className="hazard-card__title-group">
          <div className="hazard-card__heading-row">
            <h3 className="hazard-card__title">{hazardTitle}</h3>
            {isExpert && statusTag && <span className="hazard-card__sample-tag">{statusTag}</span>}
          </div>
          <div className="hazard-card__badge-row">
            <span className="hazard-card__badge">
              <RiskShapeIcon level={resolvedLevel} size={13} />
              <span className="hazard-card__badge-score tabular-nums">
                {isUnavailable ? '—' : clampedScore}
              </span>
              <span>{isUnavailable ? t('riskLevels.unavailable') : levelLabel}</span>
            </span>
            {isExpert && confidence && !isUnavailable && (
              <span className="hazard-card__confidence">{t(`confidence.${confidence}`)}</span>
            )}
          </div>
          {isExpert &&
            !isUnavailable &&
            (epaAqi != null || whoRatio != null || camsDomain != null || severityLabel) && (
            <div className="hazard-card__pills">
              {camsDomain && (
                <span className="hazard-card__metric-pill" data-cams-domain={camsDomain}>
                  {camsDomain === 'cams_europe'
                    ? t('hazardCard.camsEuropeLabel')
                    : t('hazardCard.camsGlobalLabel')}
                </span>
              )}
              {epaAqi != null && (
                <span className="hazard-card__metric-pill tabular-nums">
                  {t('hazardCard.epaAqiLabel', { value: Math.round(epaAqi) })}
                </span>
              )}
              {whoRatio != null && (
                <span className="hazard-card__metric-pill tabular-nums">
                  {t('hazardCard.whoRatioLabel', { value: whoRatio.toFixed(1) })}
                </span>
              )}
              {severityLabel && (
                <span className="hazard-card__metric-pill hazard-card__metric-pill--warn">
                  {t('hazardCard.warningFloorBadge', { severity: severityLabel })}
                </span>
              )}
            </div>
          )}
        </div>

        {isExpert && (
          <div className="hazard-card__sparkline">
            <Sparkline values={isUnavailable ? [] : trend} level={resolvedLevel} ariaLabel={trendAria} />
          </div>
        )}
      </div>

      {isUnavailable && (
        <div className="hazard-card__unavailable-box" role="status">
          <p className="hazard-card__unavailable-title">{t(`availability.${availability}`)}</p>
          {unavailableReason && <p className="hazard-card__unavailable-reason">{unavailableReason}</p>}
        </div>
      )}

      {!isExpert && !isUnavailable && topRecommendation && (
        <p className="hazard-card__summary-tip">{topRecommendation}</p>
      )}

      {isExpert && (
        <>
          <div className="hazard-card__footer">
            <dl className="hazard-card__meta">
              <div className="hazard-card__meta-item">
                <dt>{t('hazardCard.sourceLabel')}:</dt>
                <dd>{sourceLabel}</dd>
              </div>
              <div className="hazard-card__meta-item">
                <dt>{t('hazardCard.updatedLabel')}:</dt>
                <dd>{freshnessLabel}</dd>
              </div>
            </dl>

            <button
              type="button"
              className="hazard-card__toggle"
              aria-expanded={expanded}
              aria-controls={detailsId}
              onClick={() => setExpanded((prev) => !prev)}
            >
              <span>{expanded ? t('hazardCard.hideBreakdown') : t('hazardCard.whyThisScore')}</span>
              <span className="hazard-card__chevron" aria-hidden="true">
                {expanded ? '▲' : '▼'}
              </span>
            </button>
          </div>

          {expanded && (
            <div id={detailsId} className="hazard-card__breakdown">
              <div className="hazard-card__section">
                <h4 className="hazard-card__section-title">{t('hazardCard.driversHeading')}</h4>
                {drivers.length > 0 ? (
                  <ul className="hazard-card__drivers">
                    {drivers.map((driver) => (
                      <li key={`${driver.label}-${driver.value}`} className="hazard-card__driver-item">
                        <span className="hazard-card__driver-label">{driver.label}</span>
                        <span className="hazard-card__driver-val tabular-nums">
                          {driver.value}
                          {driver.weight ? ` (${driver.weight})` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="hazard-card__no-drivers">{t('hazardCard.noDrivers')}</p>
                )}
              </div>

              {typeof uncertaintyBand === 'number' && uncertaintyBand > 0 && !isUnavailable && (
                <p className="hazard-card__uncertainty tabular-nums">
                  {t('hazardCard.uncertaintyLabel', { band: Math.round(uncertaintyBand) })}
                </p>
              )}

              {missingInputs.length > 0 && (
                <div className="hazard-card__section">
                  <h4 className="hazard-card__section-title">{t('hazardCard.missingInputsHeading')}</h4>
                  <p className="hazard-card__missing-list">{missingInputs.join(', ')}</p>
                </div>
              )}

              {crossCheckNotes.length > 0 && (
                <div className="hazard-card__section">
                  <h4 className="hazard-card__section-title">{t('hazardCard.crossCheckHeading')}</h4>
                  <ul className="hazard-card__bullets">
                    {crossCheckNotes.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                </div>
              )}

              {caveats.length > 0 && (
                <div className="hazard-card__section">
                  <h4 className="hazard-card__section-title">{t('hazardCard.caveatsHeading')}</h4>
                  <ul className="hazard-card__bullets">
                    {caveats.map((caveat) => (
                      <li key={caveat}>{caveat}</li>
                    ))}
                  </ul>
                </div>
              )}

              {advice.length > 0 && (
                <div className="hazard-card__section hazard-card__section--advice">
                  <h4 className="hazard-card__section-title">{t('hazardCard.adviceHeading')}</h4>
                  <ul className="hazard-card__bullets">
                    {advice.map((tip) => (
                      <li key={tip}>{tip}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </article>
  );
}

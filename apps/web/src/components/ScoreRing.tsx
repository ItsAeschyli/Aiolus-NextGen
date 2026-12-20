import { useTranslation } from 'react-i18next';
import type { DataAvailability, RiskLevel } from '@aiolus/shared-types';
import { scoreToRiskLevel } from '@aiolus/scoring';
import { RiskShapeIcon } from './RiskShapeIcon';
import './ScoreRing.css';

export interface ScoreRingProps {
  score: number | null;
  level?: RiskLevel;
  availability?: DataAvailability;
  label: string;
  subtitle?: string;
  size?: 'sm' | 'md' | 'lg';
}

const SIZE_METRICS = {
  sm: { box: 96, stroke: 7, icon: 12 },
  md: { box: 132, stroke: 9, icon: 14 },
  lg: { box: 164, stroke: 11, icon: 16 },
} as const;

export function ScoreRing({
  score,
  level,
  availability = 'available',
  label,
  subtitle,
  size = 'md',
}: ScoreRingProps) {
  const { t } = useTranslation();
  const isUnavailable = availability !== 'available' || score === null;
  const clampedScore = isUnavailable ? 0 : Math.max(0, Math.min(100, Math.round(score)));
  const resolvedLevel: RiskLevel | 'unavailable' = isUnavailable
    ? 'unavailable'
    : (level ?? scoreToRiskLevel(clampedScore));

  const metrics = SIZE_METRICS[size];
  const radius = (metrics.box - metrics.stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clampedScore / 100);

  const levelName = isUnavailable
    ? t(`availability.${availability}`)
    : t(`riskLevels.${resolvedLevel}`);

  const ariaLabel = isUnavailable
    ? t('scoreRing.ariaUnavailable', { label, reason: levelName })
    : t('scoreRing.ariaScore', { label, score: clampedScore, levelName });

  return (
    <div
      className={`score-ring score-ring--${size} score-ring--level-${resolvedLevel}`}
      role="img"
      aria-label={ariaLabel}
      data-availability={availability}
      data-risk-level={resolvedLevel}
    >
      <div className="score-ring__dial" style={{ width: metrics.box, height: metrics.box }}>
        <svg
          className="score-ring__svg"
          width={metrics.box}
          height={metrics.box}
          viewBox={`0 0 ${metrics.box} ${metrics.box}`}
          aria-hidden="true"
          focusable="false"
        >
          <circle
            className="score-ring__track"
            cx={metrics.box / 2}
            cy={metrics.box / 2}
            r={radius}
            strokeWidth={metrics.stroke}
            strokeDasharray={isUnavailable ? '5 5' : undefined}
          />
          {!isUnavailable && (
            <circle
              className="score-ring__progress"
              cx={metrics.box / 2}
              cy={metrics.box / 2}
              r={radius}
              strokeWidth={metrics.stroke}
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              transform={`rotate(-90 ${metrics.box / 2} ${metrics.box / 2})`}
            />
          )}
        </svg>

        <div className="score-ring__center">
          <span className="score-ring__value tabular-nums">
            {isUnavailable ? '—' : clampedScore}
          </span>
          {!isUnavailable && size !== 'sm' && (
            <span className="score-ring__scale tabular-nums">{t('scoreRing.outOf100')}</span>
          )}
        </div>
      </div>

      <div className="score-ring__meta">
        <span className="score-ring__badge">
          <RiskShapeIcon level={resolvedLevel} size={metrics.icon} />
          <span>{isUnavailable ? t('riskLevels.unavailable') : levelName}</span>
        </span>
        <span className="score-ring__label">{label}</span>
        {subtitle && <span className="score-ring__subtitle">{subtitle}</span>}
      </div>
    </div>
  );
}

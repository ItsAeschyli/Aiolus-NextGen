import { useTranslation } from 'react-i18next';
import './Skeleton.css';

export interface SkeletonProps {
  variant?: 'card' | 'ring' | 'lines';
  lines?: number;
  label?: string;
}

export function Skeleton({ variant = 'card', lines = 3, label }: SkeletonProps) {
  const { t } = useTranslation();
  const statusLabel = label ?? t('skeleton.loading');

  return (
    <div className={`skeleton skeleton--${variant}`} role="status" aria-busy="true" aria-label={statusLabel}>
      <span className="sr-only">{statusLabel}</span>

      {variant === 'ring' && (
        <div className="skeleton__ring-wrap" aria-hidden="true">
          <div className="skeleton__circle" />
          <div className="skeleton__bar skeleton__bar--short" />
        </div>
      )}

      {variant === 'card' && (
        <div className="skeleton__card-wrap" aria-hidden="true">
          <div className="skeleton__row">
            <div className="skeleton__bar skeleton__bar--title" />
            <div className="skeleton__pill" />
          </div>
          <div className="skeleton__bar skeleton__bar--full" />
          <div className="skeleton__bar skeleton__bar--medium" />
        </div>
      )}

      {variant === 'lines' && (
        <div className="skeleton__lines-wrap" aria-hidden="true">
          {Array.from({ length: lines }, (_, index) => (
            <div
              key={index}
              className={`skeleton__bar${index === lines - 1 ? ' skeleton__bar--medium' : ' skeleton__bar--full'}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

import type { KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Horizon } from '@aeolus/shared-types';
import './TimeSlider.css';

export const HORIZONS: readonly Horizon[] = ['now', '+6h', '+24h', '+72h', '+7d'] as const;

export interface TimeSliderProps {
  value: Horizon;
  onChange: (horizon: Horizon) => void;
}

export function TimeSlider({ value, onChange }: TimeSliderProps) {
  const { t } = useTranslation();
  const currentIndex = HORIZONS.indexOf(value);
  const isPartialCoverage = value === '+7d';

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIdx = (idx + 1) % HORIZONS.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIdx = (idx - 1 + HORIZONS.length) % HORIZONS.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = HORIZONS.length - 1;
    }

    if (nextIdx !== null) {
      const target = HORIZONS[nextIdx];
      if (target) {
        event.preventDefault();
        onChange(target);
        const parent = event.currentTarget.parentElement;
        const buttons = parent?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
        buttons?.[nextIdx]?.focus();
      }
    }
  };

  return (
    <div className="time-slider">
      <div
        className="time-slider__group"
        role="radiogroup"
        aria-label={t('a11y.horizonSelector')}
      >
        {HORIZONS.map((horizon, idx) => {
          const checked = horizon === value;
          return (
            <button
              key={horizon}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked || (currentIndex === -1 && idx === 0) ? 0 : -1}
              className={`time-slider__option${checked ? ' time-slider__option--active' : ''}`}
              onClick={() => onChange(horizon)}
              onKeyDown={(e) => handleKeyDown(e, idx)}
            >
              <span className="time-slider__dot" aria-hidden="true" />
              <span className="time-slider__label tabular-nums">{t(`horizons.${horizon}`)}</span>
            </button>
          );
        })}
      </div>

      <p
        className={`time-slider__honesty${isPartialCoverage ? ' time-slider__honesty--warn' : ''}`}
        role="status"
        aria-live="polite"
      >
        <span className="time-slider__honesty-icon" aria-hidden="true">
          {isPartialCoverage ? '⚠' : 'ℹ'}
        </span>
        <span>{t(`horizons.honesty.${value}`)}</span>
      </p>
    </div>
  );
}

import { useTranslation } from 'react-i18next';
import type { ActiveHazard } from '../store/useAppStore';
import './LayerChips.css';

const LAYER_OPTIONS: readonly ActiveHazard[] = ['overall', 'heat', 'flood', 'air', 'storm'] as const;

export interface LayerChipsProps {
  value: ActiveHazard;
  onChange: (hazard: ActiveHazard) => void;
}

function LayerIcon({ hazard }: { hazard: ActiveHazard }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
      {hazard === 'overall' && (
        <>
          <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="8" cy="8" r="2" fill="currentColor" />
        </>
      )}
      {hazard === 'heat' && (
        <>
          <circle cx="8" cy="8" r="3" stroke="currentColor" strokeWidth="1.6" />
          <path
            d="M8 1.5V3.2M8 12.8V14.5M1.5 8H3.2M12.8 8H14.5M3.4 3.4L4.6 4.6M11.4 11.4L12.6 12.6M12.6 3.4L11.4 4.6M4.6 11.4L3.4 12.6"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </>
      )}
      {hazard === 'flood' && (
        <path
          d="M2 10.5C3.5 9.2 5 9.2 6.5 10.5C8 11.8 9.5 11.8 11 10.5C12.2 9.5 13.2 9.3 14 9.8M2 6.5C3.5 5.2 5 5.2 6.5 6.5C8 7.8 9.5 7.8 11 6.5C12.2 5.5 13.2 5.3 14 5.8"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      )}
      {hazard === 'air' && (
        <path
          d="M2 6H10.5C11.6 6 12.5 5.1 12.5 4C12.5 2.9 11.6 2 10.5 2C9.5 2 8.7 2.7 8.5 3.6M2 9.5H12.5C13.6 9.5 14.5 10.4 14.5 11.5C14.5 12.6 13.6 13.5 12.5 13.5C11.5 13.5 10.7 12.8 10.5 11.9M2 12.5H7.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      )}
      {hazard === 'storm' && (
        <path
          d="M9.2 1.8L3.8 8.6H7.8L6.8 14.2L12.2 7.4H8.2L9.2 1.8Z"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

export function LayerChips({ value, onChange }: LayerChipsProps) {
  const { t } = useTranslation();

  return (
    <div className="layer-chips" role="group" aria-label={t('a11y.hazardFilter')}>
      {LAYER_OPTIONS.map((hazard) => {
        const pressed = value === hazard;
        return (
          <button
            key={hazard}
            type="button"
            className={`layer-chips__chip${pressed ? ' layer-chips__chip--active' : ''}`}
            aria-pressed={pressed}
            onClick={() => onChange(hazard)}
          >
            <LayerIcon hazard={hazard} />
            <span>{t(`hazards.${hazard}`)}</span>
          </button>
        );
      })}
    </div>
  );
}

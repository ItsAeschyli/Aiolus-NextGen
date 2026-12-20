import type { RiskLevel } from '@aiolus/shared-types';

export interface RiskShapeIconProps {
  level: RiskLevel | 'unavailable';
  size?: number;
  className?: string;
}

/**
 * Distinct geometric shape per risk level so color is never the sole indicator (WCAG 1.4.1).
 * 1: Circle | 2: Rounded square | 3: Triangle | 4: Diamond | 5: Octagon + ! | unavailable: Dashed circle
 */
export function RiskShapeIcon({ level, size = 14, className }: RiskShapeIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      {level === 1 && <circle cx="8" cy="8" r="5.5" fill="currentColor" />}
      {level === 2 && <rect x="2.75" y="2.75" width="10.5" height="10.5" rx="2.2" fill="currentColor" />}
      {level === 3 && <path d="M8 2.2L14.2 13.4H1.8L8 2.2Z" fill="currentColor" />}
      {level === 4 && <path d="M8 1.6L14.4 8L8 14.4L1.6 8L8 1.6Z" fill="currentColor" />}
      {level === 5 && (
        <>
          <path
            d="M5.2 1.8H10.8L14.2 5.2V10.8L10.8 14.2H5.2L1.8 10.8V5.2L5.2 1.8Z"
            stroke="currentColor"
            strokeWidth="1.8"
            fill="none"
          />
          <path d="M8 4.6V8.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="8" cy="11.3" r="1.05" fill="currentColor" />
        </>
      )}
      {level === 'unavailable' && (
        <>
          <circle
            cx="8"
            cy="8"
            r="5.5"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeDasharray="2.5 2"
          />
          <path d="M4.5 11.5L11.5 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

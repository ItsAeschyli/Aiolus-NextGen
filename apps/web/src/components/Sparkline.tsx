import type { RiskLevel } from '@aeolus/shared-types';
import './Sparkline.css';

export interface SparklineProps {
  values: readonly number[];
  ariaLabel: string;
  level?: RiskLevel | 'unavailable';
  width?: number;
  height?: number;
  autoScale?: boolean;
}

export function Sparkline({
  values,
  ariaLabel,
  level = 1,
  width = 128,
  height = 36,
  autoScale = true,
}: SparklineProps) {
  const padX = 4;
  const padY = 5;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  if (values.length < 2 || level === 'unavailable') {
    return (
      <svg
        className="sparkline sparkline--unavailable"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={ariaLabel}
      >
        <line
          className="sparkline__empty-line"
          x1={padX}
          y1={height / 2}
          x2={width - padX}
          y2={height / 2}
        />
      </svg>
    );
  }

  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const min = autoScale ? rawMin : Math.min(rawMin, 0);
  const max = autoScale ? rawMax : Math.max(rawMax, 100);
  const span = max - min;

  const coords = values.map((val, idx) => {
    const x = padX + (idx / (values.length - 1)) * innerW;
    const normalized = span <= 1e-6 ? 0.5 : (val - min) / span;
    const y = padY + (1 - normalized) * innerH;
    return { x, y };
  });

  const polylinePoints = coords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
  const last = coords.at(-1);
  const first = coords.at(0);
  const areaPoints =
    first && last
      ? `${first.x.toFixed(1)},${(height - padY).toFixed(1)} ${polylinePoints} ${last.x.toFixed(1)},${(height - padY).toFixed(1)}`
      : '';

  return (
    <svg
      className={`sparkline sparkline--level-${level}`}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={ariaLabel}
    >
      {areaPoints && <polygon className="sparkline__area" points={areaPoints} />}
      <polyline className="sparkline__line" points={polylinePoints} />
      {last && <circle className="sparkline__dot" cx={last.x} cy={last.y} r="3" />}
    </svg>
  );
}

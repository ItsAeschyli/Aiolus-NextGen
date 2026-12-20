import './EmptyState.css';

export interface EmptyStateProps {
  variant?: 'empty' | 'unavailable' | 'error';
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}

export function EmptyState({
  variant = 'unavailable',
  title,
  description,
  actionLabel,
  onAction,
}: EmptyStateProps) {
  return (
    <div
      className={`empty-state empty-state--${variant}`}
      role={variant === 'error' ? 'alert' : 'status'}
    >
      <div className="empty-state__icon" aria-hidden="true">
        {variant === 'error' && '⚠'}
        {variant === 'unavailable' && '◌'}
        {variant === 'empty' && '○'}
      </div>

      <div className="empty-state__body">
        <h3 className="empty-state__title">{title}</h3>
        <p className="empty-state__description">{description}</p>
        {actionLabel && onAction && (
          <button type="button" className="empty-state__action" onClick={onAction}>
            {actionLabel}
          </button>
        )}
      </div>
    </div>
  );
}

import { useTranslation } from 'react-i18next';
import './Breadcrumb.css';

export interface BreadcrumbItem {
  id: string;
  label: string;
}

export interface BreadcrumbProps {
  items: readonly BreadcrumbItem[];
  onSelect: (index: number) => void;
}

export function Breadcrumb({ items, onSelect }: BreadcrumbProps) {
  const { t } = useTranslation();

  return (
    <nav className="breadcrumb" aria-label={t('a11y.locationBreadcrumb')}>
      <ol className="breadcrumb__list">
        {items.map((item, idx) => {
          const isLast = idx === items.length - 1;
          return (
            <li key={item.id} className="breadcrumb__item">
              {idx > 0 && (
                <span className="breadcrumb__sep" aria-hidden="true">
                  ›
                </span>
              )}
              {isLast ? (
                <span className="breadcrumb__current" aria-current="location">
                  {item.label}
                </span>
              ) : (
                <button
                  type="button"
                  className="breadcrumb__link"
                  onClick={() => onSelect(idx)}
                >
                  {item.label}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

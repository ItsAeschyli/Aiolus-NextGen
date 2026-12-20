import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import './ResponsivePanel.css';

export interface ResponsivePanelProps {
  title: string;
  subtitle?: string;
  children: ReactNode;
}

export function ResponsivePanel({ title, subtitle, children }: ResponsivePanelProps) {
  const { t } = useTranslation();
  const [sheetState, setSheetState] = useState<'half' | 'expanded' | 'collapsed'>('half');

  const toggleExpand = () => {
    setSheetState((prev) => (prev === 'expanded' ? 'half' : 'expanded'));
  };

  return (
    <aside
      className={`responsive-panel responsive-panel--${sheetState}`}
      aria-label={t('a11y.riskPanel')}
    >
      <div className="responsive-panel__grabber" aria-hidden="true">
        <span className="responsive-panel__grabber-bar" />
      </div>

      <header className="responsive-panel__header">
        <div className="responsive-panel__titles">
          <h2 className="responsive-panel__title">{title}</h2>
          {subtitle && <p className="responsive-panel__subtitle">{subtitle}</p>}
        </div>

        <div className="responsive-panel__controls">
          <button
            type="button"
            className="responsive-panel__btn"
            aria-expanded={sheetState === 'expanded'}
            aria-label={sheetState === 'expanded' ? t('panel.collapse') : t('panel.expand')}
            onClick={toggleExpand}
          >
            <span aria-hidden="true">{sheetState === 'expanded' ? '⤓' : '⤒'}</span>
          </button>

          <button
            type="button"
            className="responsive-panel__btn"
            aria-label={sheetState === 'collapsed' ? t('panel.openSheet') : t('panel.close')}
            onClick={() => setSheetState((prev) => (prev === 'collapsed' ? 'half' : 'collapsed'))}
          >
            <span aria-hidden="true">{sheetState === 'collapsed' ? '+' : '✕'}</span>
          </button>
        </div>
      </header>

      <div className="responsive-panel__body">{children}</div>
    </aside>
  );
}

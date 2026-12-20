import { useEffect, useId, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { foldTurkish, type AdminUnitRecord } from '@aiolus/shared-types';
import { fetchBoundaryChildren } from '../lib/api';
import { useAppStore } from '../store/useAppStore';
import { EmptyState } from './EmptyState';
import { Skeleton } from './Skeleton';
import './AdminListView.css';

export interface AdminListViewProps {
  parentId: string | null;
  selectedUnitId: string | null;
  selectedLeafName?: string | null;
  onSelectUnit: (unit: AdminUnitRecord) => void;
}

export function AdminListView({
  parentId,
  selectedUnitId,
  selectedLeafName,
  onSelectUnit,
}: AdminListViewProps) {
  const { t } = useTranslation();
  const language = useAppStore((s) => s.language);
  const [filterText, setFilterText] = useState('');
  const filterId = useId();

  useEffect(() => {
    setFilterText('');
  }, [parentId]);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['boundaries', 'children', parentId ?? 'world'],
    queryFn: ({ signal }) => fetchBoundaryChildren(parentId, signal),
    staleTime: 5 * 60_000,
    retry: 1,
  });

  const items = data?.items ?? [];

  const filteredItems = useMemo(() => {
    const folded = foldTurkish(filterText.trim());
    if (!folded) return items;
    return items.filter((unit) => {
      const candidates = [
        unit.searchKey,
        foldTurkish(unit.name),
        foldTurkish(unit.nameTr),
        foldTurkish(unit.nameEn),
        foldTurkish(unit.unitId),
      ];
      return candidates.some((c) => c.includes(folded));
    });
  }, [items, filterText]);

  const levelHeading = useMemo(() => {
    const first = items[0];
    if (!parentId || first?.level === 0) return t('listView.headingWorld');
    if (first?.level === 1) return t('listView.headingAdm1');
    return t('listView.headingAdm2');
  }, [items, parentId, t]);

  return (
    <section className="admin-list" aria-label={t('a11y.listRegion')}>
      <div className="admin-list__header">
        <div className="admin-list__title-row">
          <h2 className="admin-list__heading">{levelHeading}</h2>
          <span className="admin-list__count tabular-nums">
            {t('listView.countLabel', { count: filteredItems.length })}
          </span>
        </div>

        <div className="admin-list__filter">
          <label htmlFor={filterId} className="sr-only">
            {t('listView.filterLabel')}
          </label>
          <input
            id={filterId}
            type="search"
            className="admin-list__input"
            placeholder={t('listView.filterPlaceholder')}
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
          />
        </div>
      </div>

      {selectedLeafName && (
        <p className="admin-list__leaf-notice" role="status">
          {t('listView.selectedLeafNotice', { name: selectedLeafName })}
        </p>
      )}

      {isLoading ? (
        <div className="admin-list__loading">
          <Skeleton variant="card" />
          <Skeleton variant="card" />
        </div>
      ) : isError ? (
        <EmptyState
          variant="unavailable"
          title={t('listView.unavailableTitle')}
          description={t('listView.unavailableBody')}
        />
      ) : filteredItems.length === 0 ? (
        <EmptyState
          variant="empty"
          title={t('listView.emptyTitle')}
          description={t('listView.emptyBody')}
        />
      ) : (
        <ul className="admin-list__items">
          {filteredItems.map((unit) => {
            const displayName = language === 'tr' ? unit.nameTr || unit.name : unit.nameEn || unit.name;
            const levelLabel = unit.localizedLevelLabel[language] || unit.localizedLevelLabel.en;
            const isSelected = selectedUnitId === unit.unitId;

            return (
              <li
                key={unit.unitId}
                className={`admin-list__item${isSelected ? ' admin-list__item--selected' : ''}`}
              >
                <button
                  type="button"
                  className="admin-list__row-btn"
                  aria-current={isSelected ? 'location' : undefined}
                  onClick={() => onSelectUnit(unit)}
                >
                  <span className="admin-list__row-main">
                    <span className="admin-list__row-name">{displayName}</span>
                    <span className="admin-list__row-meta">
                      <span className="admin-list__badge">{levelLabel}</span>
                      <span className="admin-list__code tabular-nums">{unit.unitId}</span>
                    </span>
                  </span>
                  <span className="admin-list__row-action">
                    {unit.hasChildren ? t('listView.drillDown') : t('listView.inspect')}
                    <span aria-hidden="true"> ›</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

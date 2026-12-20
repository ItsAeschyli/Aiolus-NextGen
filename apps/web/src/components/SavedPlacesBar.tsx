import { useTranslation } from 'react-i18next';
import type { SavedPlace, TriggeredLocalAlert } from '@aeolus/shared-types';
import './SavedPlacesBar.css';

export interface SavedPlacesBarProps {
  places: readonly SavedPlace[];
  triggeredAlerts: readonly TriggeredLocalAlert[];
  activeUnitId: string | null;
  onSelectPlace: (place: SavedPlace) => void;
  onRemovePlace: (id: string) => void;
}

export function SavedPlacesBar({
  places,
  triggeredAlerts,
  activeUnitId,
  onSelectPlace,
  onRemovePlace,
}: SavedPlacesBarProps) {
  const { t } = useTranslation();

  if (places.length === 0) return null;

  const alertedPlaceIds = new Set(triggeredAlerts.map((a) => a.placeId));

  return (
    <section className="saved-places" aria-label={t('a11y.savedPlacesRegion')}>
      <span className="saved-places__heading">{t('savedPlaces.heading')}:</span>
      <ul className="saved-places__list">
        {places.map((place) => {
          const isActive = Boolean(place.unitId && place.unitId === activeUnitId);
          const hasAlert = alertedPlaceIds.has(place.id);
          const catKey =
            place.category === 'home'
              ? 'savedPlaces.categoryHome'
              : place.category === 'work'
                ? 'savedPlaces.categoryWork'
                : place.category === 'school'
                  ? 'savedPlaces.categorySchool'
                  : 'savedPlaces.categoryOther';

          return (
            <li
              key={place.id}
              className={`saved-places__item${isActive ? ' saved-places__item--active' : ''}`}
            >
              <button
                type="button"
                className="saved-places__jump"
                onClick={() => onSelectPlace(place)}
              >
                <span className="saved-places__cat">{t(catKey)}</span>
                <span className="saved-places__name">{place.name}</span>
                {hasAlert && (
                  <span className="saved-places__alert-dot" aria-label="Alert">
                    !
                  </span>
                )}
              </button>
              <button
                type="button"
                className="saved-places__remove"
                aria-label={t('savedPlaces.removeLabel', { name: place.name })}
                onClick={() => onRemovePlace(place.id)}
              >
                <span aria-hidden="true">✕</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

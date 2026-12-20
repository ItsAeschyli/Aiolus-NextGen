import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { GeocodeResult } from '@aeolus/shared-types';
import { fetchGeocode } from '../lib/api';
import { useAppStore } from '../store/useAppStore';
import './SearchBar.css';

export interface SearchBarProps {
  onSelectResult: (result: GeocodeResult) => void;
  onGeolocate: (lat: number, lon: number) => void;
}

export function SearchBar({ onSelectResult, onGeolocate }: SearchBarProps) {
  const { t } = useTranslation();
  const language = useAppStore((s) => s.language);
  const addToast = useAppStore((s) => s.addToast);

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [locating, setLocating] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listboxId = useId();
  const inputId = useId();

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setDebouncedQuery('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query]);

  const { data, isFetching, isError } = useQuery({
    queryKey: ['geocode', debouncedQuery, language],
    queryFn: ({ signal }) => fetchGeocode(debouncedQuery, language, signal),
    enabled: debouncedQuery.length >= 1,
    staleTime: 60_000,
    retry: 0,
  });

  const results = data?.results ?? [];

  useEffect(() => {
    setActiveIndex(results.length > 0 ? 0 : -1);
  }, [debouncedQuery, results.length]);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const commitResult = (item: GeocodeResult) => {
    onSelectResult(item);
    setQuery(item.name);
    setIsOpen(false);
    setActiveIndex(-1);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      if (isOpen || query.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        setIsOpen(false);
        if (query.length > 0 && !isOpen) {
          setQuery('');
        }
      }
      return;
    }

    if (!isOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      if (debouncedQuery.length > 0) {
        setIsOpen(true);
      }
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (results.length > 0) {
        setActiveIndex((prev) => (prev + 1) % results.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (results.length > 0) {
        setActiveIndex((prev) => (prev <= 0 ? results.length - 1 : prev - 1));
      }
    } else if (event.key === 'Enter' && isOpen && activeIndex >= 0) {
      const selected = results[activeIndex];
      if (selected) {
        event.preventDefault();
        commitResult(selected);
      }
    }
  };

  const handleGeolocateClick = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      addToast({
        title: t('search.geoUnsupportedTitle'),
        message: t('search.geoUnsupportedBody'),
        tone: 'warning',
      });
      return;
    }

    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocating(false);
        onGeolocate(position.coords.latitude, position.coords.longitude);
      },
      (error) => {
        setLocating(false);
        const denied = error.code === error.PERMISSION_DENIED;
        addToast({
          title: denied ? t('search.geoDeniedTitle') : t('search.geoErrorTitle'),
          message: denied ? t('search.geoDeniedBody') : t('search.geoErrorBody'),
          tone: denied ? 'info' : 'warning',
        });
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60_000 }
    );
  };

  const showDropdown = isOpen && debouncedQuery.length >= 1;
  const activeOptionId =
    showDropdown && activeIndex >= 0 && results[activeIndex]
      ? `${listboxId}-opt-${activeIndex}`
      : undefined;

  return (
    <div ref={containerRef} className="search-bar">
      <div className="search-bar__input-wrap">
        <label htmlFor={inputId} className="sr-only">
          {t('search.label')}
        </label>
        <span className="search-bar__icon" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <circle cx="7" cy="7" r="4.75" stroke="currentColor" strokeWidth="1.6" />
            <path d="M10.75 10.75L14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </span>
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          className="search-bar__input"
          role="combobox"
          aria-expanded={showDropdown}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={activeOptionId}
          autoComplete="off"
          spellCheck={false}
          placeholder={t('search.placeholder')}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIsOpen(true);
          }}
          onFocus={() => {
            if (query.trim().length > 0) {
              setIsOpen(true);
            }
          }}
          onKeyDown={handleKeyDown}
        />
        {query.length > 0 && (
          <button
            type="button"
            className="search-bar__clear"
            aria-label={t('search.clear')}
            onClick={() => {
              setQuery('');
              setDebouncedQuery('');
              setIsOpen(false);
              inputRef.current?.focus();
            }}
          >
            <span aria-hidden="true">✕</span>
          </button>
        )}
      </div>

      <button
        type="button"
        className="search-bar__geo-btn"
        onClick={handleGeolocateClick}
        disabled={locating}
        aria-label={locating ? t('search.locating') : t('search.myLocation')}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="3" stroke="currentColor" strokeWidth="1.6" />
          <path
            d="M8 1.5V3.5M8 12.5V14.5M1.5 8H3.5M12.5 8H14.5"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
        <span className="search-bar__geo-text">
          {locating ? t('search.locating') : t('search.myLocation')}
        </span>
      </button>

      {showDropdown && (
        <div className="search-bar__dropdown" role="presentation">
          {isFetching && results.length === 0 ? (
            <p className="search-bar__status" role="status">
              {t('search.loading')}
            </p>
          ) : isError ? (
            <p className="search-bar__status" role="alert">
              {t('search.error')}
            </p>
          ) : results.length === 0 ? (
            <p className="search-bar__status" role="status">
              {t('search.noResults')}
            </p>
          ) : (
            <ul id={listboxId} role="listbox" aria-label={t('search.label')} className="search-bar__list">
              {results.map((item, idx) => {
                const isActive = idx === activeIndex;
                return (
                  <li
                    key={item.id}
                    id={`${listboxId}-opt-${idx}`}
                    role="option"
                    aria-selected={isActive}
                    className={`search-bar__option${isActive ? ' search-bar__option--active' : ''}`}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      commitResult(item);
                    }}
                  >
                    <div className="search-bar__option-main">
                      <span className="search-bar__option-name">{item.name}</span>
                      <span className="search-bar__option-display">{item.displayName}</span>
                    </div>
                    <span className="search-bar__option-chip">{item.adminLabel}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

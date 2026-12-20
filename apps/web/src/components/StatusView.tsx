import { useTranslation } from 'react-i18next';
import type { LanguageCode, ProviderHealthStatus } from '@aiolus/shared-types';
import { useSystemStatus } from '../hooks/useHazardData';
import { useAppStore } from '../store/useAppStore';
import { EmptyState } from './EmptyState';
import { RiskShapeIcon } from './RiskShapeIcon';
import { Skeleton } from './Skeleton';
import './StatusView.css';

function formatTimestamp(iso: string | null | undefined, lang: LanguageCode): string {
  if (!iso) return '—';
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return date.toLocaleString(lang === 'tr' ? 'tr-TR' : 'en-US', {
      dateStyle: 'short',
      timeStyle: 'short',
    });
  } catch {
    return iso;
  }
}

function formatDurationMs(ms: number | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  if (ms >= 86_400_000) return `${Math.round(ms / 86_400_000)}d`;
  if (ms >= 3_600_000) return `${Math.round(ms / 3_600_000)}h`;
  if (ms >= 60_000) return `${Math.round(ms / 60_000)}m`;
  return `${Math.round(ms / 1000)}s`;
}

function resolveProviderStatus(
  provider: ProviderHealthStatus,
  t: (k: string) => string
): { label: string; tone: 'healthy' | 'degraded' | 'open' | 'muted'; iconLevel: 1 | 2 | 4 | 'unavailable' } {
  const status = String(provider.state);
  if (status === 'healthy' || status === 'ok') {
    return { label: t('statusView.statusHealthy'), tone: 'healthy', iconLevel: 1 };
  }
  if (status === 'circuit_open' || status === 'down') {
    return { label: t('statusView.statusCircuitOpen'), tone: 'open', iconLevel: 4 };
  }
  if (status === 'degraded' || status === 'stale') {
    return { label: t('statusView.statusDegraded'), tone: 'degraded', iconLevel: 2 };
  }
  if (status === 'unconfigured') {
    return { label: t('statusView.statusUnconfigured'), tone: 'muted', iconLevel: 'unavailable' };
  }
  if (status === 'disabled') {
    return { label: t('statusView.statusDisabled'), tone: 'muted', iconLevel: 'unavailable' };
  }
  return { label: t('statusView.statusUnknown'), tone: 'muted', iconLevel: 'unavailable' };
}

export interface StatusViewProps {
  onBackToMap: () => void;
}

export function StatusView({ onBackToMap }: StatusViewProps) {
  const { t } = useTranslation();
  const language = useAppStore((s) => s.language);
  const { data, isLoading, isError, isFetching, refetch } = useSystemStatus(true);

  return (
    <section className="status-view" aria-label={t('a11y.statusRegion')}>
      <header className="status-view__header">
        <div className="status-view__title-block">
          <h2 className="status-view__title">{t('statusView.title')}</h2>
          <p className="status-view__subtitle">{t('statusView.subtitle')}</p>
        </div>

        <div className="status-view__actions">
          <button
            type="button"
            className="status-view__btn"
            onClick={() => void refetch()}
            disabled={isFetching}
          >
            {t('statusView.refresh')}
          </button>
          <button
            type="button"
            className="status-view__btn status-view__btn--primary"
            onClick={onBackToMap}
          >
            {t('statusView.backToMap')}
          </button>
        </div>
      </header>

      {isLoading ? (
        <div className="status-view__loading">
          <Skeleton variant="card" />
          <Skeleton variant="card" />
        </div>
      ) : isError || !data ? (
        <EmptyState
          variant="error"
          title={t('statusView.errorTitle')}
          description={t('statusView.errorBody')}
          actionLabel={t('statusView.refresh')}
          onAction={() => void refetch()}
        />
      ) : (
        <>
          <div
            className={`status-view__banner status-view__banner--${data.status}`}
            role="status"
          >
            <span className="status-view__banner-title">
              <RiskShapeIcon level={data.status === 'ok' ? 1 : 2} size={15} />
              <span>
                {data.status === 'ok' ? t('statusView.overallOk') : t('statusView.overallDegraded')}
              </span>
            </span>
            <span className="status-view__banner-time tabular-nums">
              {t('statusView.lastChecked')}: {formatTimestamp(data.timestamp, language)}
            </span>
          </div>

          <div className="status-view__summary-grid">
            <article className="status-view__stat-card">
              <h3 className="status-view__card-heading">{t('statusView.cacheHeading')}</h3>
              <dl className="status-view__stat-list">
                <div>
                  <dt>{t('statusView.cacheKeys')}</dt>
                  <dd className="tabular-nums">{data.cache.keys}</dd>
                </div>
                <div>
                  <dt>{t('statusView.cacheHits')}</dt>
                  <dd className="tabular-nums">{data.cache.hits}</dd>
                </div>
                <div>
                  <dt>{t('statusView.cacheMisses')}</dt>
                  <dd className="tabular-nums">{data.cache.misses}</dd>
                </div>
              </dl>
            </article>

            <article className="status-view__stat-card">
              <h3 className="status-view__card-heading">{t('statusView.artifactsHeading')}</h3>
              <dl className="status-view__artifact-list">
                <div>
                  <dt>{t('statusView.boundariesArtifact')}</dt>
                  <dd className="tabular-nums">
                    {data.artifacts.boundariesGeneratedAt
                      ? formatTimestamp(data.artifacts.boundariesGeneratedAt, language)
                      : t('statusView.notLoaded')}
                  </dd>
                </div>
                <div>
                  <dt>{t('statusView.era5Artifact')}</dt>
                  <dd className="tabular-nums">
                    {data.artifacts.era5GeneratedAt
                      ? `${formatTimestamp(data.artifacts.era5GeneratedAt, language)} · ${t('statusView.era5Cells', { count: data.artifacts.era5CellCount })}`
                      : t('statusView.notLoaded')}
                  </dd>
                </div>
                <div>
                  <dt>{t('statusView.tier1Artifact')}</dt>
                  <dd className="tabular-nums">
                    {data.artifacts.tier1GeneratedAt
                      ? formatTimestamp(data.artifacts.tier1GeneratedAt, language)
                      : t('statusView.notLoaded')}
                  </dd>
                </div>
              </dl>

              {data.artifacts.tier1Layers && data.artifacts.tier1Layers.length > 0 && (
                <ul className="status-view__layer-list">
                  {data.artifacts.tier1Layers.map((layer) => {
                    const isAvail = layer.availability === 'available';
                    return (
                      <li key={layer.id} className="status-view__layer-item" data-layer-id={layer.id}>
                        <span className="status-view__layer-name">
                          {layer.name}
                          {layer.coverage && (
                            <span className="status-view__layer-cov">
                              {' '}
                              (
                              {layer.coverage === 'global'
                                ? t('statusView.coverageGlobal')
                                : t('statusView.coverageTr')}
                              )
                            </span>
                          )}
                        </span>
                        <span
                          className={`status-view__layer-badge ${
                            isAvail
                              ? 'status-view__layer-badge--ok'
                              : 'status-view__layer-badge--muted'
                          }`}
                        >
                          {isAvail ? t('statusView.layerAvailable') : t('statusView.layerUnavailable')}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </article>
          </div>

          <div className="status-view__providers-section">
            <h3 className="status-view__section-heading">{t('statusView.providersHeading')}</h3>
            <div className="status-view__providers-grid">
              {data.providers.map((provider) => {
                const resolved = resolveProviderStatus(provider, t);
                const circuitLabel =
                  provider.circuitState === 'open'
                    ? t('statusView.circuitOpen')
                    : provider.circuitState === 'half_open'
                      ? t('statusView.circuitHalfOpen')
                      : t('statusView.circuitClosed');

                return (
                  <article key={provider.id} className="provider-card" data-provider={provider.id}>
                    <div className="provider-card__top">
                      <div>
                        <h4 className="provider-card__name">{provider.name}</h4>
                        <span className="provider-card__id tabular-nums">{provider.id}</span>
                      </div>
                      <span className={`provider-card__badge provider-card__badge--${resolved.tone}`}>
                        <RiskShapeIcon level={resolved.iconLevel} size={12} />
                        <span>{resolved.label}</span>
                      </span>
                    </div>

                    <dl className="provider-card__meta">
                      <div>
                        <dt>{t('statusView.circuitLabel')}</dt>
                        <dd>{circuitLabel}</dd>
                      </div>
                      <div>
                        <dt>{t('statusView.latencyLabel')}</dt>
                        <dd className="tabular-nums">
                          {typeof provider.latencyMs === 'number' ? `${Math.round(provider.latencyMs)} ms` : '—'}
                        </dd>
                      </div>
                      <div>
                        <dt>{t('statusView.ttlLabel')}</dt>
                        <dd className="tabular-nums">
                          {formatDurationMs(provider.ttlMs)} / {formatDurationMs(provider.maxStaleMs)}
                        </dd>
                      </div>
                      <div>
                        <dt>{t('statusView.lastSuccessLabel')}</dt>
                        <dd className="tabular-nums">
                          {formatTimestamp(provider.lastSuccessAt, language)}
                        </dd>
                      </div>
                    </dl>

                    {provider.attribution && (
                      <p className="provider-card__attribution">
                        <strong>{t('statusView.attributionLabel')}:</strong> {provider.attribution}
                      </p>
                    )}

                    {provider.lastError && (
                      <p className="provider-card__error">{provider.lastError}</p>
                    )}
                  </article>
                );
              })}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

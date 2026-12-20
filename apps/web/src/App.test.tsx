import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './i18n';
import i18n from './i18n';
import App from './App';
import { ScoreRing } from './components/ScoreRing';
import { resetMemoryDbForTests } from './db/indexedDb';
import { parseUrlState, serializeFullUrl, serializeUrlState } from './lib/urlState';
import {
  DETAIL_MODE_STORAGE_KEY,
  PROJECTION_STORAGE_KEY,
  THEME_STORAGE_KEY,
  useAppStore,
} from './store/useAppStore';

function renderApp() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  );
}

describe('Aeolus M2–M7 Web UI', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    resetMemoryDbForTests();
    window.history.replaceState(null, '', '/');
    document.documentElement.setAttribute('data-theme', 'light');
    document.documentElement.lang = 'tr';
    await i18n.changeLanguage('tr');
    useAppStore.setState({
      theme: 'light',
      language: 'tr',
      projection: 'globe',
      detailMode: 'regular',
      unitSystem: 'metric',
      viewMode: 'map',
      activeHazard: 'overall',
      horizon: 'now',
      scoreMode: 'general',
      selectedCountryId: null,
      selectedAdm1Id: null,
      selectedAdm2Id: null,
      selectedPoint: null,
      activeBbox: null,
      activeRasterLayers: [],
      profiles: [],
      activeProfileId: null,
      savedPlaces: [],
      alertRules: [],
      triggeredAlerts: [],
      onboardingDismissed: true,
      onDeviceHydrated: true,
      profileModalOpen: false,
      editingProfileId: null,
      toasts: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('renders in Turkish by default with Aeolus brand, World breadcrumb, and 112 disclaimer', () => {
    renderApp();

    expect(document.documentElement.lang).toBe('tr');
    expect(screen.getByText('Aeolus')).toBeInTheDocument();
    expect(screen.getByText('Dünya')).toBeInTheDocument();
    expect(
      screen.getAllByText(/Tıbbi tavsiye değildir; acil durumlarda 112'yi/i).length
    ).toBeGreaterThanOrEqual(1);
  });

  it('toggles Light/Dark theme and updates data-theme attribute and localStorage', () => {
    renderApp();

    const toDarkBtn = screen.getByRole('button', { name: 'Koyu temaya geç' });
    fireEvent.click(toDarkBtn);

    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    const toLightBtn = screen.getByRole('button', { name: 'Açık temaya geç' });
    fireEvent.click(toLightBtn);

    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('toggles Regular <-> Expert mode and persists to localStorage', () => {
    renderApp();

    const regularBtn = screen.getByRole('button', { name: 'Günlük' });
    const expertBtn = screen.getByRole('button', { name: 'Uzman' });

    expect(regularBtn).toHaveAttribute('aria-pressed', 'true');
    expect(expertBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(expertBtn);
    expect(expertBtn).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem(DETAIL_MODE_STORAGE_KEY)).toBe('expert');
  });

  it('toggles between Turkish (tr) and English (en)', () => {
    renderApp();

    const langBtn = screen.getByRole('button', { name: 'TR / EN — Dili İngilizce yap' });
    fireEvent.click(langBtn);

    expect(document.documentElement.lang).toBe('en');
    expect(
      screen.getAllByText(/Not medical advice; in emergencies call 112/i).length
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('World')).toBeInTheDocument();

    const backToTrBtn = screen.getByRole('button', { name: 'EN / TR — Switch language to Turkish' });
    fireEvent.click(backToTrBtn);

    expect(document.documentElement.lang).toBe('tr');
    expect(
      screen.getAllByText(/Tıbbi tavsiye değildir; acil durumlarda 112'yi/i).length
    ).toBeGreaterThanOrEqual(1);
  });

  it('toggles 3D Globe / 2D Map projection and persists to localStorage', async () => {
    renderApp();

    const toggle = await screen.findByTestId('projection-toggle');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(window.localStorage.getItem(PROJECTION_STORAGE_KEY)).toBe('mercator');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem(PROJECTION_STORAGE_KEY)).toBe('globe');
  });

  it('switches between Map, List, Status, Settings, and Attribution views', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/status')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            timestamp: '2026-12-20T08:00:00Z',
            providers: [
              {
                id: 'open-meteo-forecast',
                name: 'Open-Meteo Forecast',
                state: 'healthy',
                circuitState: 'closed',
                latencyMs: 120,
                ttlMs: 1_800_000,
                maxStaleMs: 10_800_000,
                lastSuccessAt: '2026-12-20T07:59:00Z',
                lastError: null,
                attribution: 'Open-Meteo (CC BY 4.0)',
              },
            ],
            cache: { keys: 4, hits: 12, misses: 3 },
            artifacts: {
              boundariesGeneratedAt: '2026-12-20T07:15:00Z',
              era5GeneratedAt: '2026-12-20T07:50:00Z',
              era5CellCount: 150,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ parentId: 'world', count: 0, items: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    renderApp();

    fireEvent.click(screen.getByRole('button', { name: 'Liste' }));
    expect(
      screen.getByRole('region', { name: 'Erişilebilir hiyerarşik bölge listesi' })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Durum' }));
    await waitFor(() => {
      expect(screen.getByText('Open-Meteo Forecast')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Ayarlar' }));
    expect(
      screen.getByRole('region', { name: 'Ayarlar ve gizlilik yönetimi' })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Atıf ve Lisanslar' }));
    expect(
      screen.getByRole('region', { name: 'Veri kaynakları, atıflar ve lisanslar' })
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /NASA GMAO GEOS-5 FP/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /NOAA NCEP GFS/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Copernicus \/ ECMWF CAMS/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /MET Norway/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Sensor\.Community/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /ESA WorldCover 2021/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /NASA GIBS MODIS Terra/i })).toBeInTheDocument();
  });

  it('parses and serializes URL deep-link state and clean routes without PII', () => {
    const parsed = parseUrlState('?c=TR&a1=TR:06&a2=TR:06:cankaya&view=list&profile=secret');
    expect(parsed).toEqual({
      c: 'TR',
      a1: 'TR:06',
      a2: 'TR:06:cankaya',
      view: 'list',
    });

    expect(parseUrlState('', '/status').view).toBe('status');
    expect(parseUrlState('', '/settings').view).toBe('settings');
    expect(parseUrlState('', '/attribution').view).toBe('attribution');

    expect(
      serializeUrlState({
        selectedCountryId: 'TR',
        selectedAdm1Id: 'TR:06',
        selectedAdm2Id: 'TR:06:cankaya',
        viewMode: 'map',
      })
    ).toBe('?c=TR&a1=TR:06&a2=TR:06:cankaya');

    expect(
      serializeFullUrl({
        selectedCountryId: 'TR',
        selectedAdm1Id: null,
        selectedAdm2Id: null,
        viewMode: 'attribution',
      })
    ).toBe('/attribution');
  });

  it('performs Turkish diacritic search via /api/v1/geocode', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/geocode')) {
        return new Response(
          JSON.stringify({
            query: 'cankaya',
            results: [
              {
                id: 'TR:06:cankaya',
                unitId: 'TR:06:cankaya',
                name: 'Çankaya',
                displayName: 'Çankaya, Ankara, Türkiye',
                adminLabel: 'İlçe',
                iso2: 'TR',
                level: 2,
                lat: 39.91,
                lon: 32.86,
                source: 'local_admin',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
    });

    renderApp();

    const input = screen.getByRole('combobox', { name: 'Ülke, il, ilçe veya yer ara' });
    fireEvent.change(input, { target: { value: 'cankaya' } });

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Çankaya/i })).toBeInTheDocument();
    });
  });

  it('updates aria-pressed when selecting LayerChips', () => {
    renderApp();

    const overallChip = screen.getByRole('button', { name: 'Genel Risk' });
    const heatChip = screen.getByRole('button', { name: 'Sıcaklık' });
    const stormChip = screen.getByRole('button', { name: 'Fırtına' });

    expect(overallChip).toHaveAttribute('aria-pressed', 'true');
    expect(heatChip).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(heatChip);
    expect(heatChip).toHaveAttribute('aria-pressed', 'true');
    expect(overallChip).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(stormChip);
    expect(stormChip).toHaveAttribute('aria-pressed', 'true');
    expect(heatChip).toHaveAttribute('aria-pressed', 'false');
  });

  it('renders ScoreRing unavailable state cleanly without a fake numeric score', () => {
    render(
      <ScoreRing
        score={null}
        availability="unavailable_at_horizon"
        label="Hava Kalitesi"
        subtitle="+7 gün"
      />
    );

    const ring = screen.getByRole('img', {
      name: /Hava Kalitesi: Bu tahmin ufkunda veri mevcut değil/i,
    });
    expect(ring).toHaveAttribute('data-availability', 'unavailable_at_horizon');
    expect(ring).toHaveAttribute('data-risk-level', 'unavailable');
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.getByText('Mevcut Değil')).toBeInTheDocument();
  });
});

import { useTranslation } from 'react-i18next';
import { useAppStore } from '../store/useAppStore';
import './AttributionView.css';

interface ProviderAttributionItem {
  name: string;
  role: { tr: string; en: string };
  license: string;
  note: { tr: string; en: string };
}

const PROVIDER_ATTRIBUTIONS: readonly ProviderAttributionItem[] = [
  {
    name: 'Open-Meteo (Forecast, GloFAS Flood, Elevation, ERA5 Archive)',
    role: {
      tr: 'Meteoroloji, taşkın debisi, rakım ve 1991–2020 klimatoloji referansı',
      en: 'Meteorology, flood discharge, elevation, and 1991–2020 climatology reference',
    },
    license: 'CC BY 4.0 (Non-commercial free tier)',
    note: {
      tr: 'Ticari dağıtımlar için Open-Meteo ücretli API lisansı gerekir.',
      en: 'Commercial deployments require a paid Open-Meteo API plan.',
    },
  },
  {
    name: 'Copernicus / ECMWF CAMS (cams_europe 11 km & cams_global 45 km)',
    role: {
      tr: 'Avrupa/Türkiye (11 km) ve küresel (45 km) atmosferik hava kalitesi modeli (PM2.5, PM10, O₃, NO₂, AOD)',
      en: 'European/Türkiye (11 km) and global (45 km) atmospheric air quality models (PM2.5, PM10, O₃, NO₂, AOD)',
    },
    license: 'Copernicus CAMS Open License · via Open-Meteo (CC BY 4.0 non-commercial)',
    note: {
      tr: 'Türkiye ve Avrupa koordinatlarında otomatik olarak 11 km cams_europe etki alanı seçilir.',
      en: 'Automatically selects 11 km cams_europe domain across Europe and Türkiye.',
    },
  },
  {
    name: 'NASA GMAO GEOS-5 FP (OPeNDAP)',
    role: {
      tr: 'Anahtarsız küresel atmosferik çapraz doğrulama (2m sıcaklık, 10m rüzgar, yüzey sıcaklığı, toz PM2.5 & AOD)',
      en: 'Keyless global atmospheric cross-check (2m temperature, 10m wind, surface temp, dust PM2.5 & AOD)',
    },
    license: 'Public Domain (NASA Open Data)',
    note: {
      tr: 'NASA NCCS OPeNDAP üzerinden tek noktalı hafif ASCII dilimleri ile sorgulanır.',
      en: 'Queried via lightweight single-point ASCII slices from NASA NCCS OPeNDAP.',
    },
  },
  {
    name: 'NOAA NCEP GFS (via Open-Meteo GFS)',
    role: {
      tr: 'Bağımsız NOAA küresel tahmin çapraz doğrulaması (sıcaklık, yağış, rüzgar, CAPE) ve yedek model',
      en: 'Independent NOAA global forecast cross-check (temp, precip, wind, CAPE) and automatic fallback',
    },
    license: 'Public Domain (NOAA NCEP) · via Open-Meteo (CC BY 4.0 non-commercial)',
    note: {
      tr: 'Birincil tahmin akışı aksadığında otomatik yedek kaynak olarak devreye girer.',
      en: 'Serves as automatic fallback if primary forecast adapter degrades.',
    },
  },
  {
    name: 'MET Norway Locationforecast 2.0',
    role: {
      tr: 'ECMWF tabanlı anahtarsız bağımsız meteoroloji çapraz doğrulaması',
      en: 'Keyless ECMWF-backed independent meteorological cross-check',
    },
    license: 'CC BY 4.0 (Norwegian Meteorological Institute)',
    note: {
      tr: 'Uyumlu User-Agent kimliği ile nokta detayında çapraz doğrulama sağlar.',
      en: 'Provides point-level cross-check with compliant User-Agent identification.',
    },
  },
  {
    name: 'Sensor.Community',
    role: {
      tr: 'Anahtarsız açık dış mekan yer istasyonu PM2.5 ve PM10 gözlemleri',
      en: 'Keyless open outdoor ground-station PM2.5 and PM10 measurements',
    },
    license: 'ODbL (Sensor.Community Contributors)',
    note: {
      tr: 'Yalnızca dış mekan sensörleri filtrelenip medyan değerle çapraz doğrulama yapılır.',
      en: 'Filters outdoor sensors only and computes median PM2.5/PM10 for ground cross-checks.',
    },
  },
  {
    name: 'NASA FIRMS (VIIRS NOAA-20 NRT Public 24h CSV & Area API)',
    role: {
      tr: 'Yakın gerçek zamanlı (Şimdi / +6 sa) 50 km yangın sıcak noktası ve duman bağlamı',
      en: 'Near-real-time (Now / +6h) 50 km wildfire hotspot and smoke context',
    },
    license: 'Public Domain (NASA LANCE / Earthdata Open Data)',
    note: {
      tr: 'API anahtarı olmadığında anahtarsız NASA FIRMS 24 saatlik açık CSV akışı otomatik kullanılır.',
      en: 'Automatically uses keyless NASA FIRMS public 24h CSV feeds when no MAP key is configured.',
    },
  },
  {
    name: 'ESA WorldCover 2021 (10m AWS Open Data COG)',
    role: {
      tr: '10 m çözünürlüklü geçirimsiz kentsel yüzey ve yeşil alan oranları (Tier 1 Türkiye)',
      en: '10 m resolution impervious urban surface and green cover fractions (Tier 1 Türkiye)',
    },
    license: 'CC BY 4.0 (ESA WorldCover Consortium)',
    note: {
      tr: 'AWS Open Data herkese açık COG karolarından HTTP Range istekleriyle çevrimdışı işlenir.',
      en: 'Processed offline via HTTP Range requests against public AWS Open Data COG tiles.',
    },
  },
  {
    name: 'NASA GIBS MODIS Terra Daytime LST (WMTS)',
    role: {
      tr: '3B Küre ve 2B Harita üzerinde küresel anahtarsız uydu yüzey sıcaklığı (LST) katmanı',
      en: 'Global keyless satellite Land Surface Temperature (LST) raster overlay on 3D Globe & 2D Map',
    },
    license: 'Public Domain (NASA Earthdata / GIBS Open Data)',
    note: {
      tr: 'Doğrudan MapLibre raster katmanı olarak küresel kapsama sunar.',
      en: 'Draped natively as a global MapLibre raster overlay.',
    },
  },
  {
    name: 'OpenFreeMap / OpenMapTiles / OpenStreetMap',
    role: {
      tr: 'Vektör harita altlığı, serinleme/barınma noktaları (POI), akarsu ve ana yol yakınlığı',
      en: 'Basemap vector tiles, cooling/shelter POIs, waterways & major roads',
    },
    license: 'ODbL (© OpenStreetMap contributors) · BSD / CC BY',
    note: {
      tr: 'OpenFreeMap © OpenMapTiles · © OpenStreetMap contributors.',
      en: 'OpenFreeMap © OpenMapTiles · © OpenStreetMap contributors.',
    },
  },
  {
    name: 'geoBoundaries (gbOpen) & Natural Earth',
    role: {
      tr: 'Küresel ADM0, Tier-2 ADM1 ve Tier-1 Türkiye 81 il + 973 ilçe sınırları',
      en: 'Global ADM0, Tier-2 ADM1, and Tier-1 Türkiye 81 provinces + 973 districts',
    },
    license: 'CC BY 4.0 (geoBoundaries) · Public Domain (Natural Earth)',
    note: {
      tr: 'Kompakt PMTiles v3 arşivlerine çevrimdışı olarak paketlenir.',
      en: 'Pre-processed offline into compact PMTiles v3 archives.',
    },
  },
  {
    name: 'Copernicus DEM GLO-30/90 & Copernicus Data Space Ecosystem (CDSE)',
    role: {
      tr: 'Rakım, arazi eğimi raster karoları ve isteğe bağlı Sentinel-3 SLSTR LST',
      en: 'Elevation, terrain slope raster tiles, and optional Sentinel-3 SLSTR LST',
    },
    license: 'Copernicus Open Data License / CC BY 4.0',
    note: {
      tr: 'Sentinel-3 SLSTR LST sunucu tarafı CDSE kimlik bilgileri yapılandırıldığında etkinleşir.',
      en: 'Sentinel-3 SLSTR LST activates when server-side CDSE credentials are configured.',
    },
  },
  {
    name: 'NASA POWER (MERRA-2 Reanalysis)',
    role: {
      tr: '1991–2020 günlük klimatoloji persentil referans tamamlayıcısı',
      en: '1991–2020 daily climatology percentile reference supplement',
    },
    license: 'Public Domain (NASA Earthdata Open Data)',
    note: {
      tr: 'Çevrimdışı ERA5/MERRA-2 klimatoloji ızgarasında kullanılır.',
      en: 'Used inside the pre-baked offline 1991–2020 climatology grid.',
    },
  },
  {
    name: 'Meteoroloji Genel Müdürlüğü (MGM) — Sunucu Proxy',
    role: {
      tr: 'Türkiye anlık gözlemleri ve MeteoUyarı resmi meteoroloji uyarıları',
      en: 'Authoritative Türkiye current observations & MeteoUyarı official warnings',
    },
    license: 'MGM public meteorological service (server-side feature-flagged proxy)',
    note: {
      tr: 'Olay kodlarından asla yapay yağış miktarı üretilmez.',
      en: 'Never fabricates rainfall totals from weather event codes.',
    },
  },
  {
    name: 'Meteoalarm, NOAA NWS CAP & GDACS',
    role: {
      tr: '3 durumlu dürüst resmi hava ve afet uyarı akışları',
      en: 'Official severe-weather & disaster warning feeds (3-state honest model)',
    },
    license: 'Public / Open Warning Feeds',
    note: {
      tr: 'Ulusal uyarı akışı entegre olmayan bölgelerde dürüstçe unsupported_region gösterilir.',
      en: 'Regions without integrated national feeds honestly display unsupported_region.',
    },
  },
  {
    name: 'OpenWeatherMap & OpenAQ v3 (İsteğe Bağlı Sunucu Çapraz Doğrulama)',
    role: {
      tr: 'Nokta düzeyinde bağımsız hava durumu ve referans PM2.5 istasyon doğrulaması',
      en: 'Independent point-level weather and station PM2.5 cross-check',
    },
    license: 'OWM Terms / OpenAQ Open Data (CC BY 4.0)',
    note: {
      tr: 'API anahtarları yalnızca sunucu ortamında kalır; tarayıcıya asla sızmaz.',
      en: 'API keys stay strictly server-side and are never exposed to the browser.',
    },
  },
];

const FONT_ATTRIBUTIONS = [
  { name: 'Google Sans Flex Variable (@fontsource-variable/google-sans-flex)', license: 'SIL Open Font License 1.1' },
  { name: 'Inter Variable (@fontsource-variable/inter)', license: 'SIL Open Font License 1.1' },
  { name: 'JetBrains Mono Variable (@fontsource-variable/jetbrains-mono)', license: 'SIL Open Font License 1.1' },
];

export interface AttributionViewProps {
  onBackToMap: () => void;
}

export function AttributionView({ onBackToMap }: AttributionViewProps) {
  const { t } = useTranslation();
  const language = useAppStore((s) => s.language);

  return (
    <section className="attribution-view" aria-label={t('a11y.attributionRegion')}>
      <header className="attribution-view__header">
        <div>
          <h2 className="attribution-view__title">{t('attribution.title')}</h2>
          <p className="attribution-view__subtitle">{t('attribution.subtitle')}</p>
        </div>
        <button type="button" className="attribution-view__btn" onClick={onBackToMap}>
          {t('attribution.backToMap')}
        </button>
      </header>

      <div className="attribution-view__notice" role="note">
        <strong>{t('attribution.openMeteoWarningTitle')}</strong>
        <p>{t('attribution.openMeteoWarningBody')}</p>
      </div>

      <div className="attribution-view__section">
        <h3 className="attribution-view__heading">{t('attribution.providersHeading')}</h3>
        <div className="attribution-view__grid">
          {PROVIDER_ATTRIBUTIONS.map((item) => (
            <article key={item.name} className="attribution-card">
              <h4 className="attribution-card__name">{item.name}</h4>
              <p className="attribution-card__license">{item.license}</p>
              <p className="attribution-card__role">{item.role[language]}</p>
              <p className="attribution-card__note">{item.note[language]}</p>
            </article>
          ))}
        </div>
      </div>

      <div className="attribution-view__section">
        <h3 className="attribution-view__heading">{t('attribution.fontsHeading')}</h3>
        <ul className="attribution-view__fonts">
          {FONT_ATTRIBUTIONS.map((font) => (
            <li key={font.name} className="attribution-view__font-item">
              <strong>{font.name}</strong>
              <span>{font.license}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export type ViewMode = 'map' | 'list' | 'status' | 'settings' | 'attribution';

export interface UrlHierarchyState {
  c: string | null;
  a1: string | null;
  a2: string | null;
  view: ViewMode | null;
}

const SAFE_UNIT_ID_RE = /^[A-Za-z0-9:_-]{2,80}$/;

function sanitizeUnitParam(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!SAFE_UNIT_ID_RE.test(trimmed)) return null;
  return trimmed;
}

/**
 * Parses URL query parameters (?c=TR&a1=TR:06&a2=TR:06:cankaya&view=list|status|settings|attribution)
 * and clean pathnames (/status, /settings, /attribution).
 * Strictly ignores any unknown/profile parameters to uphold zero-PII deep-link invariants.
 */
export function parseUrlState(search: string, pathname = '/'): UrlHierarchyState {
  const params = new URLSearchParams(search);
  const c = sanitizeUnitParam(params.get('c'));
  const a1 = sanitizeUnitParam(params.get('a1'));
  const a2 = sanitizeUnitParam(params.get('a2'));
  const rawView = params.get('view');

  let view: ViewMode | null =
    rawView === 'list' ||
    rawView === 'map' ||
    rawView === 'status' ||
    rawView === 'settings' ||
    rawView === 'attribution'
      ? rawView
      : null;

  const cleanPath = pathname.replace(/\/+$/, '') || '/';
  if (cleanPath === '/status') view = 'status';
  else if (cleanPath === '/settings') view = 'settings';
  else if (cleanPath === '/attribution') view = 'attribution';

  return {
    c: c ? c.toUpperCase() : null,
    a1: a1 ?? null,
    a2: a2 ?? null,
    view,
  };
}

/**
 * Serializes hierarchy & view mode into a clean readable query string.
 * Preserves colons in unitIds (e.g. ?c=TR&a1=TR:06&a2=TR:06:cankaya) while encoding unsafe chars.
 * Never writes personal profile data or raw user coordinates.
 */
export function serializeUrlState(state: {
  selectedCountryId: string | null;
  selectedAdm1Id: string | null;
  selectedAdm2Id: string | null;
  viewMode: ViewMode;
}): string {
  const parts: string[] = [];
  const encodeUnit = (val: string) => encodeURIComponent(val).replace(/%3A/gi, ':');

  if (state.selectedCountryId) {
    parts.push(`c=${encodeUnit(state.selectedCountryId)}`);
    if (state.selectedAdm1Id) {
      parts.push(`a1=${encodeUnit(state.selectedAdm1Id)}`);
      if (state.selectedAdm2Id) {
        parts.push(`a2=${encodeUnit(state.selectedAdm2Id)}`);
      }
    }
  }

  if (state.viewMode === 'list') {
    parts.push('view=list');
  }

  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

export function serializeFullUrl(
  state: {
    selectedCountryId: string | null;
    selectedAdm1Id: string | null;
    selectedAdm2Id: string | null;
    viewMode: ViewMode;
  },
  hash = ''
): string {
  if (state.viewMode === 'status') return `/status${hash}`;
  if (state.viewMode === 'settings') return `/settings${hash}`;
  if (state.viewMode === 'attribution') return `/attribution${hash}`;
  const search = serializeUrlState(state);
  return `/${search}${hash}`;
}

export function getDeepestUnitId(state: {
  selectedCountryId: string | null;
  selectedAdm1Id: string | null;
  selectedAdm2Id: string | null;
}): string | null {
  return state.selectedAdm2Id ?? state.selectedAdm1Id ?? state.selectedCountryId ?? null;
}

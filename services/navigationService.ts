import { api, isApiRequestError } from '@/services/apiClient';
import { isSupportedLanguage } from '@/i18n/translations';
import type { AppLanguage } from '@/stores/settingsStore';
import * as Location from 'expo-location';
import { Platform } from 'react-native';

export type NavigationPoint = {
  lat: number;
  lng: number;
};

export type NavigationStep = NavigationPoint & {
  instruction: string;
  distance: number;
  duration: number;
  maneuver_type: string;
  modifier: string;
  bearing_after: number;
};

export type NavigationRoute = {
  destination_label?: string | null;
  dest_lat: number;
  dest_lng: number;
  geometry: NavigationPoint[];
  provider: string;
  steps: NavigationStep[];
  total_distance: number;
  total_duration: number;
};

export type NavigationRouteRequest = {
  origin_lat: number;
  origin_lng: number;
  destination?: string;
  dest_lat?: number;
  dest_lng?: number;
  language?: AppLanguage;
  travel_mode?: 'driving' | 'walking';
};

const CONTINUE_STEP_TYPES = new Set(['continue', 'depart', 'new name', 'notification']);
const RETRIABLE_ROUTE_STATUS_CODES = new Set([408, 425, 429, 500, 502, 503, 504]);
const BACKEND_ROUTE_RETRY_ATTEMPTS = 2;
const BACKEND_ROUTE_RETRY_DELAY_MS = 650;
const PUBLIC_ROUTE_RETRY_ATTEMPTS = 2;
const PUBLIC_ROUTE_RETRY_DELAY_MS = 500;
const PUBLIC_ROUTE_REQUEST_TIMEOUT_MS = 12000;

const NAVIGATION_COPY = {
  en: {
    arrived: 'You have arrived.',
    back: 'Back',
    calculatingRoute: 'Finding the best route...',
    cameraLabel: 'Camera',
    cameraPermissionBody: 'Camera access is required to keep the live preview active during navigation.',
    continueStraight: 'Continue straight.',
    destinationAhead: 'Continue straight to your destination',
    destinationAheadNow: 'Your destination is right ahead.',
    destinationNotFound: 'Destination not found.',
    destinationLabel: 'Destination',
    destinationPlaceholder: 'Where do you want to go?',
    gpsUnavailable: 'Unable to keep a reliable GPS fix. Move to an open area and try again.',
    gpsWeak: 'GPS signal is weak. Move toward an open area.',
    guidanceLabel: 'Voice guidance',
    livePreview: 'Live camera preview',
    locationLabel: 'Location',
    locationPermissionBody: 'Location access is required to start turn-by-turn guidance.',
    nextTurnLabel: 'Next turn',
    noRouteFound: 'No route was found for that destination.',
    providerLabel: 'Routing',
    recalculating: 'You moved away from the route. Recalculating now.',
    repeat: 'Repeat',
    routeReady: 'Route ready.',
    routeUnavailable: 'Route guidance is unavailable right now. Please try again.',
    screenTitle: 'GPS Navigation',
    searchingRoute: 'Searching route...',
    setupHint: 'Enter a destination and keep the live camera preview available for hands-free guidance.',
    startNavigation: 'Start Navigation',
    stop: 'Stop navigation',
    turnLeft: 'Turn left',
    turnLeftNow: 'Turn left now.',
    turnRight: 'Turn right',
    turnRightNow: 'Turn right now.',
    uTurn: 'Make a U-turn',
    uTurnNow: 'Make a U-turn now.',
    slightLeft: 'Bear left',
    slightLeftNow: 'Bear left now.',
    slightRight: 'Bear right',
    slightRightNow: 'Bear right now.',
    sharpLeft: 'Take a sharp left',
    sharpLeftNow: 'Take a sharp left now.',
    sharpRight: 'Take a sharp right',
    sharpRightNow: 'Take a sharp right now.',
    straight: 'Continue straight',
    straightNow: 'Continue straight now.',
    destinationDistance: 'To destination',
  },
  fr: {
    arrived: 'Vous etes arrive.',
    back: 'Retour',
    calculatingRoute: 'Recherche du meilleur itineraire...',
    cameraLabel: 'Camera',
    cameraPermissionBody: 'L acces camera est necessaire pour garder l apercu en direct pendant la navigation.',
    continueStraight: 'Continuez tout droit.',
    destinationAhead: 'Continuez tout droit jusqu a votre destination',
    destinationAheadNow: 'Votre destination est juste devant.',
    destinationNotFound: 'Destination introuvable.',
    destinationLabel: 'Destination',
    destinationPlaceholder: 'Ou voulez-vous aller ?',
    gpsUnavailable: 'Impossible de garder un signal GPS fiable. Deplacez-vous vers un espace ouvert puis reessayez.',
    gpsWeak: 'Le signal GPS est faible. Deplacez-vous vers un espace ouvert.',
    guidanceLabel: 'Guidage vocal',
    livePreview: 'Apercu camera en direct',
    locationLabel: 'Position',
    locationPermissionBody: 'L acces a la position est necessaire pour demarrer le guidage vocal.',
    nextTurnLabel: 'Prochain virage',
    noRouteFound: 'Aucun itineraire trouve pour cette destination.',
    providerLabel: 'Routage',
    recalculating: 'Vous etes sorti de l itineraire. Recalcul en cours.',
    repeat: 'Repeter',
    routeReady: 'Itineraire pret.',
    routeUnavailable: 'Le guidage est indisponible pour le moment. Reessayez.',
    screenTitle: 'Navigation GPS',
    searchingRoute: 'Recherche de l itineraire...',
    setupHint: 'Entrez une destination et gardez l apercu camera actif pour un guidage mains libres.',
    startNavigation: 'Demarrer la navigation',
    stop: 'Arreter la navigation',
    turnLeft: 'Tournez a gauche',
    turnLeftNow: 'Tournez a gauche maintenant.',
    turnRight: 'Tournez a droite',
    turnRightNow: 'Tournez a droite maintenant.',
    uTurn: 'Faites demi-tour',
    uTurnNow: 'Faites demi-tour maintenant.',
    slightLeft: 'Legerement a gauche',
    slightLeftNow: 'Legerement a gauche maintenant.',
    slightRight: 'Legerement a droite',
    slightRightNow: 'Legerement a droite maintenant.',
    sharpLeft: 'Prenez un virage serre a gauche',
    sharpLeftNow: 'Prenez un virage serre a gauche maintenant.',
    sharpRight: 'Prenez un virage serre a droite',
    sharpRightNow: 'Prenez un virage serre a droite maintenant.',
    straight: 'Continuez tout droit',
    straightNow: 'Continuez tout droit maintenant.',
    destinationDistance: 'Jusqu a la destination',
  },
  ar: {
    arrived: 'لقد وصلت.',
    back: 'رجوع',
    calculatingRoute: 'جارٍ البحث عن أفضل مسار...',
    cameraLabel: 'الكاميرا',
    cameraPermissionBody: 'إذن الكاميرا مطلوب للإبقاء على المعاينة الحية أثناء الملاحة.',
    continueStraight: 'واصل القيادة مباشرة.',
    destinationNotFound: 'تعذر العثور على الوجهة.',
    destinationLabel: 'الوجهة',
    destinationPlaceholder: 'إلى أين تريد الذهاب؟',
    gpsUnavailable: 'تعذر الحفاظ على إشارة GPS موثوقة. انتقل إلى مكان مفتوح ثم حاول مرة أخرى.',
    gpsWeak: 'إشارة GPS ضعيفة. انتقل إلى مكان مفتوح.',
    guidanceLabel: 'إرشاد مباشر',
    livePreview: 'معاينة الكاميرا المباشرة',
    locationLabel: 'الموقع',
    locationPermissionBody: 'إذن الموقع مطلوب لبدء الإرشاد الصوتي خطوة بخطوة.',
    nextTurnLabel: 'الانعطاف التالي',
    noRouteFound: 'لم يتم العثور على مسار لهذه الوجهة.',
    providerLabel: 'التوجيه',
    recalculating: 'لقد ابتعدت عن المسار. جارٍ إعادة الحساب الآن.',
    repeat: 'إعادة',
    routeReady: 'المسار جاهز. واصل القيادة مباشرة.',
    routeUnavailable: 'الإرشاد غير متاح الآن. حاول مرة أخرى.',
    screenTitle: 'ملاحة GPS',
    searchingRoute: 'جارٍ البحث عن المسار...',
    setupHint: 'أدخل وجهة وأبق معاينة الكاميرا الحية متاحة للحصول على إرشاد دون استخدام اليدين.',
    startNavigation: 'ابدأ الملاحة',
    stop: 'إيقاف الملاحة',
    turnLeft: 'انعطف يساراً',
    turnLeftNow: 'انعطف يساراً الآن.',
    turnRight: 'انعطف يميناً',
    turnRightNow: 'انعطف يميناً الآن.',
    uTurn: 'استدر للخلف',
    uTurnNow: 'استدر للخلف الآن.',
    slightLeft: 'انحرف يساراً قليلاً',
    slightLeftNow: 'انحرف يساراً قليلاً الآن.',
    slightRight: 'انحرف يميناً قليلاً',
    slightRightNow: 'انحرف يميناً قليلاً الآن.',
    sharpLeft: 'خذ منعطفاً حاداً إلى اليسار',
    sharpLeftNow: 'خذ منعطفاً حاداً إلى اليسار الآن.',
    sharpRight: 'خذ منعطفاً حاداً إلى اليمين',
    sharpRightNow: 'خذ منعطفاً حاداً إلى اليمين الآن.',
    straight: 'استمر مباشرة',
    straightNow: 'استمر مباشرة الآن.',
    destinationDistance: 'حتى الوجهة',
  },
} as const;

type NavigationCopy = (typeof NAVIGATION_COPY)[keyof typeof NAVIGATION_COPY];

type NormalizedTurn =
  | 'left'
  | 'right'
  | 'slight left'
  | 'slight right'
  | 'sharp left'
  | 'sharp right'
  | 'straight'
  | 'uturn';

function safeNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetriableRouteError(error: unknown): boolean {
  if (isApiRequestError(error) && RETRIABLE_ROUTE_STATUS_CODES.has(error.status)) {
    return true;
  }

  if (!(error instanceof Error)) {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    message.includes('timed out') ||
    message.includes('unable to reach the backend') ||
    message.includes('network request failed') ||
    message.includes('failed to fetch') ||
    message.includes('fetch failed') ||
    message.includes('load failed') ||
    message.includes('network error')
  );
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('Route request timed out.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function buildPublicRoutingHeaders(language: AppLanguage | undefined): HeadersInit {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Accept-Language': language ?? 'en',
  };

  if (Platform.OS !== 'web') {
    headers['User-Agent'] = 'VisioGuard/1.0';
  }

  return headers;
}

async function fetchJsonWithRetry<TResponse>(
  url: string,
  init: RequestInit,
  options?: {
    timeoutMs?: number;
  }
): Promise<TResponse> {
  let lastError: unknown = null;
  const timeoutMs = options?.timeoutMs ?? PUBLIC_ROUTE_REQUEST_TIMEOUT_MS;

  for (let attempt = 0; attempt < PUBLIC_ROUTE_RETRY_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchWithTimeout(url, init, timeoutMs);
      if (!response.ok) {
        const error = new Error(
          response.status === 404
            ? 'Destination not found.'
            : `Route request failed with status ${response.status}.`
        );
        if (
          RETRIABLE_ROUTE_STATUS_CODES.has(response.status) &&
          attempt < PUBLIC_ROUTE_RETRY_ATTEMPTS - 1
        ) {
          lastError = error;
          await delay(PUBLIC_ROUTE_RETRY_DELAY_MS * (attempt + 1));
          continue;
        }
        throw error;
      }

      return (await response.json()) as TResponse;
    } catch (error) {
      lastError = error;
      if (!isRetriableRouteError(error) || attempt >= PUBLIC_ROUTE_RETRY_ATTEMPTS - 1) {
        break;
      }
      await delay(PUBLIC_ROUTE_RETRY_DELAY_MS * (attempt + 1));
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Route request failed.');
}

async function resolveDestinationWithDeviceGeocoder(destination: string) {
  try {
    const results = await Location.geocodeAsync(destination);
    const match = results.find(
      (candidate) =>
        Number.isFinite(candidate.latitude) && Number.isFinite(candidate.longitude)
    );
    if (!match) {
      return null;
    }

    return {
      destinationLabel: destination,
      latitude: match.latitude,
      longitude: match.longitude,
    };
  } catch {
    return null;
  }
}

function sanitizePoint(value: unknown): NavigationPoint | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const candidate = value as Record<string, unknown>;
  const lat = safeNumber(candidate.lat, Number.NaN);
  const lng = safeNumber(candidate.lng, Number.NaN);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return null;
  }

  return { lat, lng };
}

function dedupePoints(points: NavigationPoint[]): NavigationPoint[] {
  const deduped: NavigationPoint[] = [];
  for (const point of points) {
    const previous = deduped[deduped.length - 1];
    if (previous && previous.lat === point.lat && previous.lng === point.lng) {
      continue;
    }
    deduped.push(point);
  }
  return deduped;
}

function pointsMatch(left: NavigationPoint, right: NavigationPoint) {
  return Math.abs(left.lat - right.lat) <= 0.000001 && Math.abs(left.lng - right.lng) <= 0.000001;
}

function buildGeometryFallback(
  route: Pick<NavigationRoute, 'steps' | 'dest_lat' | 'dest_lng'>,
  origin: NavigationPoint
) {
  const fallback = [
    origin,
    ...route.steps.map((step) => ({ lat: step.lat, lng: step.lng })),
    { lat: route.dest_lat, lng: route.dest_lng },
  ];
  return dedupePoints(fallback);
}

function normalizeRouteGeometry(route: NavigationRoute, origin: NavigationPoint) {
  const destination = { lat: route.dest_lat, lng: route.dest_lng };
  const normalized = route.geometry.length
    ? dedupePoints(route.geometry)
    : buildGeometryFallback(route, origin);

  if (!normalized.length) {
    return buildGeometryFallback(route, origin);
  }

  if (!pointsMatch(normalized[0], origin)) {
    normalized.unshift(origin);
  }

  const lastPoint = normalized[normalized.length - 1];
  if (!pointsMatch(lastPoint, destination)) {
    normalized.push(destination);
  }

  return dedupePoints(normalized);
}

export function getNavigationCopy(language: string | null | undefined): NavigationCopy {
  return NAVIGATION_COPY[isSupportedLanguage(language) ? language : 'en'];
}

function normalizeTurn(step: NavigationStep): NormalizedTurn {
  const normalized = `${step.modifier || ''} ${step.maneuver_type || ''}`.toLowerCase();
  if (normalized.includes('uturn') || normalized.includes('u-turn')) {
    return 'uturn';
  }
  if (normalized.includes('sharp right')) {
    return 'sharp right';
  }
  if (normalized.includes('sharp left')) {
    return 'sharp left';
  }
  if (normalized.includes('slight right') || normalized.includes('bear right')) {
    return 'slight right';
  }
  if (normalized.includes('slight left') || normalized.includes('bear left')) {
    return 'slight left';
  }
  if (normalized.includes('right')) {
    return 'right';
  }
  if (normalized.includes('left')) {
    return 'left';
  }
  return 'straight';
}

export function getNextActionableStepIndex(steps: NavigationStep[], startIndex = 0): number {
  if (!steps.length) {
    return 0;
  }

  for (let index = Math.max(0, startIndex); index < steps.length; index += 1) {
    const step = steps[index];
    if (step.maneuver_type === 'arrive') {
      return index;
    }
    if (!CONTINUE_STEP_TYPES.has(step.maneuver_type.toLowerCase())) {
      return index;
    }
  }

  return Math.max(steps.length - 1, 0);
}

export function getTurnInstruction(
  step: NavigationStep | null | undefined,
  language: AppLanguage,
  phase: 'upcoming' | 'now' = 'upcoming'
): string {
  const copy = getNavigationCopy(language);
  if (!step) {
    return phase === 'now' ? copy.straightNow : copy.straight;
  }

  if (step.maneuver_type === 'arrive') {
    if (phase === 'now') {
      return language === 'fr' ? 'Votre destination est juste devant.' : 'Your destination is right ahead.';
    }

    return language === 'fr'
      ? 'Continuez tout droit jusqu a votre destination'
      : 'Continue straight to your destination';
  }

  const turn = normalizeTurn(step);
  const immediate = phase === 'now';

  switch (turn) {
    case 'left':
      return immediate ? copy.turnLeftNow : copy.turnLeft;
    case 'right':
      return immediate ? copy.turnRightNow : copy.turnRight;
    case 'slight left':
      return immediate ? copy.slightLeftNow : copy.slightLeft;
    case 'slight right':
      return immediate ? copy.slightRightNow : copy.slightRight;
    case 'sharp left':
      return immediate ? copy.sharpLeftNow : copy.sharpLeft;
    case 'sharp right':
      return immediate ? copy.sharpRightNow : copy.sharpRight;
    case 'uturn':
      return immediate ? copy.uTurnNow : copy.uTurn;
    default:
      return immediate ? copy.straightNow : copy.straight;
  }
}

export function haversineDistanceMeters(from: NavigationPoint, to: NavigationPoint): number {
  const earthRadius = 6371000;
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(to.lat - from.lat);
  const dLng = toRad(to.lng - from.lng);
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function bearingBetweenPoints(from: NavigationPoint, to: NavigationPoint): number {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const toDeg = (value: number) => (value * 180) / Math.PI;
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(toRad(to.lat));
  const x =
    Math.cos(toRad(from.lat)) * Math.sin(toRad(to.lat)) -
    Math.sin(toRad(from.lat)) * Math.cos(toRad(to.lat)) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function distanceToSegmentMeters(
  point: { x: number; y: number },
  start: { x: number; y: number },
  end: { x: number; y: number }
) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (dx === 0 && dy === 0) {
    return Math.hypot(point.x - start.x, point.y - start.y);
  }

  const t = Math.max(
    0,
    Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy))
  );
  const projectionX = start.x + t * dx;
  const projectionY = start.y + t * dy;
  return Math.hypot(point.x - projectionX, point.y - projectionY);
}

export function pointToPolylineDistanceMeters(point: NavigationPoint, polyline: NavigationPoint[]): number {
  if (polyline.length === 0) {
    return Number.POSITIVE_INFINITY;
  }
  if (polyline.length === 1) {
    return haversineDistanceMeters(point, polyline[0]);
  }

  const referenceLat = point.lat * (Math.PI / 180);
  const lngFactor = 111320 * Math.cos(referenceLat);
  const latFactor = 110540;
  const origin = { x: 0, y: 0 };

  let minimum = Number.POSITIVE_INFINITY;
  for (let index = 0; index < polyline.length - 1; index += 1) {
    const start = polyline[index];
    const end = polyline[index + 1];
    const startMeters = {
      x: (start.lng - point.lng) * lngFactor,
      y: (start.lat - point.lat) * latFactor,
    };
    const endMeters = {
      x: (end.lng - point.lng) * lngFactor,
      y: (end.lat - point.lat) * latFactor,
    };
    minimum = Math.min(minimum, distanceToSegmentMeters(origin, startMeters, endMeters));
  }

  return minimum;
}

function sanitizeNavigationRoute(payload: unknown, origin: NavigationPoint): NavigationRoute {
  const data = (payload ?? {}) as Record<string, unknown>;

  const steps = Array.isArray(data.steps)
    ? data.steps
        .map((value) => {
          const point = sanitizePoint(value);
          if (!point || !value || typeof value !== 'object') {
            return null;
          }

          const step = value as Record<string, unknown>;
          return {
            ...point,
            instruction: typeof step.instruction === 'string' ? step.instruction : '',
            distance: safeNumber(step.distance),
            duration: safeNumber(step.duration),
            maneuver_type: typeof step.maneuver_type === 'string' ? step.maneuver_type : '',
            modifier: typeof step.modifier === 'string' ? step.modifier : '',
            bearing_after: safeNumber(step.bearing_after),
          } satisfies NavigationStep;
        })
        .filter((step): step is NavigationStep => Boolean(step))
    : [];

  const route: NavigationRoute = {
    destination_label: typeof data.destination_label === 'string' ? data.destination_label : null,
    dest_lat: safeNumber(data.dest_lat, origin.lat),
    dest_lng: safeNumber(data.dest_lng, origin.lng),
    geometry: Array.isArray(data.geometry)
      ? data.geometry
          .map((value) => sanitizePoint(value))
          .filter((point): point is NavigationPoint => Boolean(point))
      : [],
    provider: typeof data.provider === 'string' ? data.provider : 'osrm',
    steps,
    total_distance: safeNumber(data.total_distance),
    total_duration: safeNumber(data.total_duration),
  };

  route.geometry = normalizeRouteGeometry(route, origin);
  return route;
}

async function fetchPublicFallbackRoute(request: NavigationRouteRequest): Promise<NavigationRoute> {
  let destinationLat = request.dest_lat;
  let destinationLng = request.dest_lng;
  let destinationLabel = request.destination ?? null;
  const publicHeaders = buildPublicRoutingHeaders(request.language);

  if ((destinationLat == null || destinationLng == null) && request.destination?.trim()) {
    const deviceGeocodeMatch = await resolveDestinationWithDeviceGeocoder(
      request.destination.trim()
    );

    if (deviceGeocodeMatch) {
      destinationLat = deviceGeocodeMatch.latitude;
      destinationLng = deviceGeocodeMatch.longitude;
      destinationLabel = deviceGeocodeMatch.destinationLabel;
    }
    if (destinationLat == null || destinationLng == null) {
      const geocodePayload = await fetchJsonWithRetry<Record<string, string>[]>(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(
          request.destination.trim()
        )}`,
        {
          headers: publicHeaders,
          method: 'GET',
        }
      );
      const match = geocodePayload[0];
      if (!match) {
        throw new Error(getNavigationCopy(request.language).destinationNotFound);
      }

      destinationLat = Number.parseFloat(match.lat);
      destinationLng = Number.parseFloat(match.lon);
      if (!Number.isFinite(destinationLat) || !Number.isFinite(destinationLng)) {
        throw new Error(getNavigationCopy(request.language).destinationNotFound);
      }
      destinationLabel = match.display_name ?? request.destination;
    }
  }

  if (destinationLat == null || destinationLng == null) {
    throw new Error(getNavigationCopy(request.language).destinationNotFound);
  }

  const profile = (request.travel_mode ?? 'walking') === 'walking' ? 'foot' : 'driving';
  const payload = await fetchJsonWithRetry<Record<string, unknown>>(
    `https://router.project-osrm.org/route/v1/${profile}/${request.origin_lng},${request.origin_lat};${destinationLng},${destinationLat}?steps=true&overview=full&geometries=geojson&annotations=false`,
    {
      headers: publicHeaders,
      method: 'GET',
    }
  );
  const routes = Array.isArray(payload.routes) ? (payload.routes as Record<string, unknown>[]) : [];
  const route = routes[0];
  const leg = Array.isArray(route?.legs) ? (route.legs as Record<string, unknown>[])[0] : null;
  if (!route || !leg) {
    throw new Error(getNavigationCopy(request.language).noRouteFound);
  }

  const steps = Array.isArray(leg.steps)
    ? leg.steps
        .map((value) => {
          const step = value as Record<string, unknown>;
          const maneuver = (step.maneuver ?? {}) as Record<string, unknown>;
          const location = Array.isArray(maneuver.location) ? maneuver.location : [];
          const lng = typeof location[0] === 'number' ? location[0] : Number.NaN;
          const lat = typeof location[1] === 'number' ? location[1] : Number.NaN;
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
            return null;
          }

          return {
            bearing_after: safeNumber(maneuver.bearing_after),
            distance: safeNumber(step.distance),
            duration: safeNumber(step.duration),
            instruction:
              typeof maneuver.instruction === 'string'
                ? maneuver.instruction
                : typeof step.name === 'string'
                  ? step.name
                  : '',
            lat,
            lng,
            maneuver_type: typeof maneuver.type === 'string' ? maneuver.type : '',
            modifier: typeof maneuver.modifier === 'string' ? maneuver.modifier : '',
          } satisfies NavigationStep;
        })
        .filter((step): step is NavigationStep => Boolean(step))
    : [];

  const geometryCoordinates = Array.isArray((route.geometry as Record<string, unknown>)?.coordinates)
    ? ((route.geometry as Record<string, unknown>).coordinates as [number, number][])
        .map(([lng, lat]) => ({ lat, lng }))
        .filter((point) => Number.isFinite(point.lat) && Number.isFinite(point.lng))
    : [];

  const finalSteps = steps.filter((step) => step.maneuver_type !== 'arrive');
  finalSteps.push({
    bearing_after: 0,
    distance: 0,
    duration: 0,
    instruction: '',
    lat: destinationLat,
    lng: destinationLng,
    maneuver_type: 'arrive',
    modifier: 'straight',
  });

  return {
    destination_label: destinationLabel,
    dest_lat: destinationLat,
    dest_lng: destinationLng,
    geometry: geometryCoordinates.length ? dedupePoints(geometryCoordinates) : buildGeometryFallback(
      {
        dest_lat: destinationLat,
        dest_lng: destinationLng,
        steps: finalSteps,
      },
      { lat: request.origin_lat, lng: request.origin_lng }
    ),
    provider: 'osrm',
    steps: finalSteps,
    total_distance: safeNumber(route.distance),
    total_duration: safeNumber(route.duration),
  };
}

export async function fetchNavigationRoute(request: NavigationRouteRequest): Promise<NavigationRoute> {
  const origin = { lat: request.origin_lat, lng: request.origin_lng };
  const requestBody = {
    ...request,
    travel_mode: request.travel_mode ?? 'walking',
  };
  let backendError: unknown = null;

  for (let attempt = 0; attempt < BACKEND_ROUTE_RETRY_ATTEMPTS; attempt += 1) {
    try {
      const payload = await api.post('/navigation/route', requestBody);
      return sanitizeNavigationRoute(payload, origin);
    } catch (error) {
      backendError = error;
      if (!isRetriableRouteError(error) || attempt >= BACKEND_ROUTE_RETRY_ATTEMPTS - 1) {
        break;
      }
      await delay(BACKEND_ROUTE_RETRY_DELAY_MS * (attempt + 1));
    }
  }

  const fallbackRoute = await fetchPublicFallbackRoute(request).catch(() => null);
  if (fallbackRoute) {
    return fallbackRoute;
  }

  throw backendError instanceof Error ? backendError : new Error(getNavigationCopy(request.language).routeUnavailable);
}

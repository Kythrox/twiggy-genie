/**
 * Deterministic delivery ETA.
 *
 * The dataset has coordinates but no traffic, courier or road data (docs/DATASET_AUDIT.md §9.7).
 * The engine therefore uses fixed, documented assumptions and returns the same answer for the
 * same input — required for reproducible evaluation.
 *
 *   straight-line distance: Haversine over the two coordinate pairs (km)
 *   road distance:          straight-line × ROAD_DISTANCE_FACTOR (roads are not straight)
 *   travel speed:           CITY_SPEED_KMH, a conservative city average
 *   travel time:            road distance / speed, rounded up to whole minutes
 *   ETA:                    restaurant preparation time + travel time
 *
 * These numbers are estimates for planning, not live courier tracking. Every response that
 * carries an ETA also carries `isEstimate: true` and the assumptions used.
 */

export const ETA_ASSUMPTIONS = {
  /** Average city road speed in km/h. Conservative on purpose: an ETA that is too short is worse. */
  citySpeedKmh: 20,
  /** Road distance is longer than straight-line distance; 1.4 is a common urban factor. */
  roadDistanceFactor: 1.4,
  /** Distances below this are treated as the same place (GPS jitter, same block). */
  minimumDistanceKm: 0.5,
  /** A restaurant and customer in different cities is not a deliverable trip. */
  maximumDistanceKm: 40,
} as const;

/** Approximate city centre per dataset city, used when the profile has no coordinates. */
export const CITY_CENTERS: Readonly<Record<string, { lat: number; lng: number }>> = {
  Bengaluru: { lat: 12.96801, lng: 77.5871 },
  Mumbai: { lat: 19.05897, lng: 72.87822 },
  Delhi: { lat: 28.62248, lng: 77.21457 },
  Hyderabad: { lat: 17.38923, lng: 78.48036 },
  Pune: { lat: 18.51159, lng: 73.87447 },
  Chennai: { lat: 13.06893, lng: 80.27467 },
};

const EARTH_RADIUS_KM = 6371.0088;

export interface Coordinates {
  lat: number;
  lng: number;
}

export function haversineKm(from: Coordinates, to: Coordinates): number {
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(from.lat)) * Math.cos(toRadians(to.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function roadDistanceKm(from: Coordinates, to: Coordinates): number {
  const straight = haversineKm(from, to);
  return Math.max(ETA_ASSUMPTIONS.minimumDistanceKm, straight * ETA_ASSUMPTIONS.roadDistanceFactor);
}

export function travelMinutes(roadKm: number): number {
  return Math.max(1, Math.ceil((roadKm / ETA_ASSUMPTIONS.citySpeedKmh) * 60));
}

export interface EtaResult {
  /** Preparation time used for the calculation. */
  prepMinutes: number;
  travelMinutes: number;
  totalMinutes: number;
  straightLineKm: number;
  roadKm: number;
  isEstimate: true;
  assumptions: typeof ETA_ASSUMPTIONS;
}

export interface EtaInput {
  restaurant: Coordinates;
  customer: Coordinates | null;
  prepMinutes: number;
}

/**
 * Compute an ETA, or `null` when the two points are too far apart to be a city delivery.
 * Returning `null` (rather than a huge number) lets callers filter those restaurants out.
 */
export function estimateEta(input: EtaInput): EtaResult | null {
  if (!input.customer) return null;
  const straightLineKm = haversineKm(input.restaurant, input.customer);
  if (straightLineKm > ETA_ASSUMPTIONS.maximumDistanceKm) return null;
  const roadKm = roadDistanceKm(input.restaurant, input.customer);
  const travel = travelMinutes(roadKm);
  const prep = Math.max(0, Math.ceil(input.prepMinutes));
  return {
    prepMinutes: prep,
    travelMinutes: travel,
    totalMinutes: prep + travel,
    straightLineKm: Number(straightLineKm.toFixed(2)),
    roadKm: Number(roadKm.toFixed(2)),
    isEstimate: true,
    assumptions: ETA_ASSUMPTIONS,
  };
}

/** Resolve the customer point: stored coordinates first, then the city centre. */
export function customerCoordinates(profile: {
  lat?: number | null;
  lng?: number | null;
  city?: string | null;
}): Coordinates | null {
  if (typeof profile.lat === 'number' && typeof profile.lng === 'number') {
    return { lat: profile.lat, lng: profile.lng };
  }
  if (profile.city) {
    const centre = CITY_CENTERS[profile.city];
    if (centre) return centre;
  }
  return null;
}

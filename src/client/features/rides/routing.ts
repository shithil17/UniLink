/**
 * FRONTEND / ROUTING: fetches actual driving route, road distance (km),
 * and estimated duration (min) from the free OSRM API.
 * Falls back to straight-line roadKm() if offline or if OSRM fails.
 */
import { useQuery } from "@tanstack/react-query";
import { roadKm, type Place } from "../../../shared/rideGeo";

export interface RoadRoute {
  /** [lat, lng] coordinates along actual roads for Leaflet polyline */
  coords: [number, number][];
  /** Road distance in km (1 decimal) */
  km: number;
  /** Estimated driving time in minutes (null if fallback) */
  durationMin: number | null;
  /** True when using straight-line fallback instead of OSRM */
  isFallback: boolean;
}

async function fetchOsrmRoute(
  pickup: Place,
  destination: Place,
  signal?: AbortSignal,
): Promise<RoadRoute> {
  const fallback: RoadRoute = {
    coords: [
      [pickup.lat, pickup.lng],
      [destination.lat, destination.lng],
    ],
    km: roadKm(pickup, destination),
    durationMin: null,
    isFallback: true,
  };

  try {
    // OSRM expects lng,lat order
    const url = `https://router.project-osrm.org/route/v1/driving/${pickup.lng},${pickup.lat};${destination.lng},${destination.lat}?overview=full&geometries=geojson`;
    const res = await fetch(url, { signal });
    if (!res.ok) return fallback;

    const data = (await res.json()) as {
      code?: string;
      routes?: {
        distance: number;
        duration: number;
        geometry: { coordinates: [number, number][] };
      }[];
    };

    const best = data.routes?.[0];
    if (data.code !== "Ok" || !best?.geometry?.coordinates?.length) return fallback;

    return {
      // GeoJSON is [lng, lat]; Leaflet needs [lat, lng]
      coords: best.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
      km: Math.round((best.distance / 1000) * 10) / 10,
      durationMin: Math.max(1, Math.round(best.duration / 60)),
      isFallback: false,
    };
  } catch {
    return fallback;
  }
}

export function useRoadRoute(pickup: Place | null, destination: Place | null) {
  return useQuery({
    queryKey: [
      "rides-osrm-route",
      pickup?.lat.toFixed(5),
      pickup?.lng.toFixed(5),
      destination?.lat.toFixed(5),
      destination?.lng.toFixed(5),
    ],
    queryFn: ({ signal }) => fetchOsrmRoute(pickup!, destination!, signal),
    enabled: Boolean(pickup && destination),
    staleTime: 1000 * 60 * 10, // Cache route for 10 mins
    retry: false,
  });
}

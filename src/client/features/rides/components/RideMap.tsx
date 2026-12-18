/**
 * FRONTEND / MAP: interactive route map (Leaflet + OpenStreetMap, no API key).
 * interactive=true : tap the map (or a grey landmark dot) to set Pickup / Drop-off.
 * interactive=false: read-only view of a route (open request, active trip).
 * fill=true        : stretch to the parent's height (desktop side panel) instead of a fixed 240px card.
 */
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { ExternalLink } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import {
  LANDMARKS,
  MAP_CENTER,
  labelForPoint,
  roadKm,
  type Place,
} from "../../../../shared/rideGeo";
import type { RoadRoute } from "../routing";

export type MapTarget = "pickup" | "destination";

interface RideMapProps {
  pickup: Place | null;
  destination: Place | null;
  target?: MapTarget;
  onTargetChange?: (t: MapTarget) => void;
  onPick?: (target: MapTarget, place: Place) => void;
  interactive?: boolean;
  fill?: boolean;
  /** Real road route (line + km). Without it a dashed straight line and an estimate are shown. */
  route?: RoadRoute | null;
  routeLoading?: boolean;
}

/** A theme colour for Leaflet (which needs real colour strings, not Tailwind classes). */
function themeColor(cssVar: string, fallback: string) {
  if (typeof document === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim() || fallback;
}

/** Pickup = teal dot, drop-off = coral dot, both with a white ring so they read on any map tile. */
const pin = (kind: "pickup" | "drop") => {
  const fill =
    kind === "pickup"
      ? themeColor("--ride-accent", "#155e63")
      : themeColor("--color-brand", "#f2643c");
  return L.divIcon({
    className: "",
    html: `<div style="width:22px;height:22px;border-radius:9999px;background:${fill};border:4px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35)"></div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
};

export function RideMap({
  pickup,
  destination,
  target = "destination",
  onTargetChange,
  onPick,
  interactive = true,
  fill = false,
  route = null,
  routeLoading = false,
}: RideMapProps) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  // Latest props for the Leaflet handlers, which are attached once.
  const live = useRef({ target, onPick, interactive });
  useLayoutEffect(() => {
    live.current = { target, onPick, interactive };
  });

  useEffect(() => {
    if (!el.current) return;
    // Zoom buttons bottom-right: top-left holds the pickup/drop-off switch, top-right the Maps link.
    const m = L.map(el.current, { zoomControl: false }).setView(
      [MAP_CENTER.lat, MAP_CENTER.lng],
      12,
    );
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap",
    }).addTo(m);
    L.control.zoom({ position: "bottomright" }).addTo(m);

    // Landmark dots: one tap picks the exact named place.
    for (const p of LANDMARKS) {
      L.circleMarker([p.lat, p.lng], {
        radius: 5,
        color: "#64748b",
        weight: 1,
        fillColor: "#94a3b8",
        fillOpacity: 0.85,
        bubblingMouseEvents: false,
      })
        .bindTooltip(p.label, { direction: "top" })
        .on("click", () => {
          if (live.current.interactive) live.current.onPick?.(live.current.target, p);
        })
        .addTo(m);
    }
    m.on("click", (e: L.LeafletMouseEvent) => {
      if (!live.current.interactive) return;
      const { lat, lng } = e.latlng;
      live.current.onPick?.(live.current.target, { label: labelForPoint(lat, lng), lat, lng });
    });

    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    // Keep tiles filling the box when the container resizes (window resize, panel layout).
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
      layer.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    const g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    const points: L.LatLngExpression[] = [];
    if (pickup) {
      L.marker([pickup.lat, pickup.lng], { icon: pin("pickup"), interactive: false }).addTo(g);
      points.push([pickup.lat, pickup.lng]);
    }
    if (destination) {
      L.marker([destination.lat, destination.lng], { icon: pin("drop"), interactive: false }).addTo(
        g,
      );
      points.push([destination.lat, destination.lng]);
    }
    if (pickup && destination) {
      const road = route && !route.isFallback ? route.coords : null;
      const line = L.polyline(road ?? points, {
        color: themeColor("--ride-accent", "#155e63"),
        weight: road ? 5 : 4,
        opacity: 0.85,
        dashArray: road ? undefined : "8 8",
      }).addTo(g);
      m.fitBounds(line.getBounds(), { padding: [40, 40], maxZoom: 15 });
    } else if (points.length === 1) {
      m.setView(points[0], Math.max(m.getZoom(), 13));
    } else {
      m.setView([MAP_CENTER.lat, MAP_CENTER.lng], 12);
    }
  }, [pickup, destination, route]);

  const km = route?.km ?? (pickup && destination ? roadKm(pickup, destination) : null);
  const note = routeLoading
    ? "Finding the road route…"
    : route?.isFallback
      ? "Straight-line estimate (road routing unavailable)"
      : null;
  const gmaps =
    pickup && destination
      ? `https://www.google.com/maps/dir/?api=1&origin=${pickup.lat},${pickup.lng}&destination=${destination.lat},${destination.lng}`
      : null;

  return (
    <div
      // `isolate` keeps Leaflet's high z-indexes (400-1000) inside the map, so sheets and dialogs
      // (Auto-Pilot, chat) always cover it.
      className={`relative isolate overflow-hidden rounded-2xl border border-ride-line ${fill ? "h-full" : "mb-4 h-[240px]"}`}
    >
      <div ref={el} className="h-full w-full" aria-label="Route map" />

      {interactive && onTargetChange && (
        <div className="absolute top-2 left-2 z-[1000] flex gap-1 rounded-full bg-ride-card/95 p-0.5 shadow-sm">
          {(
            [
              ["pickup", "Set pickup"],
              ["destination", "Set drop-off"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => onTargetChange(id)}
              className={`rounded-full px-2.5 py-1 text-[11px] font-bold transition-colors ${
                target === id ? "bg-ride-ink text-ride-card" : "text-ride-muted"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {km !== null && (
        <div className="absolute bottom-6 left-2 z-[1000] rounded-xl bg-ride-card/95 px-2.5 py-1 text-xs font-bold text-ride-ink shadow-sm">
          <div>{km} km</div>
          {note && <div className="text-[10px] font-semibold text-ride-muted">{note}</div>}
        </div>
      )}
      {gmaps && (
        <a
          href={gmaps}
          target="_blank"
          rel="noreferrer"
          className="absolute top-2 right-2 z-[1000] flex items-center gap-1 rounded-full bg-ride-card/95 px-2.5 py-1 text-[11px] font-bold text-ride-ink shadow-sm"
        >
          Google Maps <ExternalLink className="h-3 w-3" />
        </a>
      )}
    </div>
  );
}

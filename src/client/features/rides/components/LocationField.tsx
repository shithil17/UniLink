/**
 * FRONTEND: a text field with instant landmark suggestions + live Dhaka address search
 * (OpenStreetMap Nominatim, free, no API key). Emits a Place when a suggestion is chosen
 * (or typed exactly), or null while the text matches nothing.
 */
import { Loader2, MapPin } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { LANDMARKS, findLandmark, type Place } from "../../../../shared/rideGeo";

interface Props {
  label: string;
  place: Place | null;
  onChange: (p: Place | null) => void;
  placeholder: string;
}

interface NominatimItem {
  display_name: string;
  lat: string;
  lon: string;
}

/** Shorten long Nominatim display_name to first 2-3 readable parts. */
function formatPlaceName(displayName: string): string {
  return displayName
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(", ");
}

export function LocationField({ label, place, onChange, placeholder }: Props) {
  const [text, setText] = useState(place?.label ?? "");
  const [focused, setFocused] = useState(false);
  const [remoteResults, setRemoteResults] = useState<Place[]>([]);
  const [searching, setSearching] = useState(false);
  const id = useId();

  // The map (or a quick-pick) changed the place: show its label.
  useEffect(() => {
    if (place && place.label !== text) setText(place.label);
    // Only react to the place changing, not to every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place?.label]);

  const q = text.trim();
  const qLower = q.toLowerCase();

  // Instant local landmark matches
  const localMatches: Place[] = qLower
    ? LANDMARKS.filter((p) => p.label.toLowerCase().includes(qLower)).slice(0, 5)
    : LANDMARKS.slice(0, 6);

  // Live Dhaka search via OpenStreetMap Nominatim (debounced 350ms)
  useEffect(() => {
    if (!focused || q.length < 3 || place?.label === q) {
      setRemoteResults([]);
      setSearching(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        // Prioritizes Dhaka bounding box within Bangladesh
        const params = new URLSearchParams({
          q: q.toLowerCase().includes("dhaka") ? q : `${q}, Dhaka`,
          format: "json",
          countrycodes: "bd",
          viewbox: "90.28,23.95,90.52,23.68",
          limit: "5",
        });
        const res = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        if (!res.ok) return;
        const data = (await res.json()) as NominatimItem[];
        const parsed: Place[] = data.map((item) => ({
          label: formatPlaceName(item.display_name),
          lat: Number(item.lat),
          lng: Number(item.lon),
        }));
        setRemoteResults(parsed);
      } catch {
        // Ignore abort or network errors; local landmarks still work offline
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 350);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [q, focused, place?.label]);

  // Combine local landmarks + live results without duplicates
  const seen = new Set(localMatches.map((p) => p.label.toLowerCase()));
  const uniqueRemote = remoteResults.filter((p) => !seen.has(p.label.toLowerCase()));
  const allMatches = [...localMatches, ...uniqueRemote];

  const unresolved = !place && q.length > 0;

  return (
    <div className="relative">
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-ride-muted">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type="text"
          value={text}
          autoComplete="off"
          onFocus={() => setFocused(true)}
          onBlur={() => window.setTimeout(() => setFocused(false), 150)}
          onChange={(e) => {
            setText(e.target.value);
            onChange(findLandmark(e.target.value) ?? null);
          }}
          placeholder={placeholder}
          className={`w-full rounded-xl border bg-ride-bg px-3.5 py-2.5 pr-9 text-sm font-medium text-ride-ink focus:border-ride-ink focus:outline-none ${
            unresolved && !focused ? "border-ride-coral" : "border-ride-line"
          }`}
        />
        {searching && (
          <Loader2 className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 animate-spin text-ride-muted" />
        )}
      </div>
      {unresolved && !focused && (
        <p className="mt-1 text-[11px] font-semibold text-ride-coral">
          Pick a suggestion or tap the map.
        </p>
      )}
      {focused && (allMatches.length > 0 || searching) && (
        <ul className="absolute z-[1100] mt-1 max-h-60 w-full overflow-y-auto rounded-xl border border-ride-line bg-ride-card py-1 shadow-lg">
          {allMatches.map((p, idx) => (
            <li key={`${p.label}-${idx}`}>
              <button
                type="button"
                // onMouseDown fires before the input's blur, so the pick is not lost.
                onMouseDown={(e) => {
                  e.preventDefault();
                  setText(p.label);
                  onChange(p);
                  setFocused(false);
                }}
                className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-ride-ink hover:bg-ride-chip"
              >
                <MapPin className="h-3.5 w-3.5 shrink-0 text-ride-muted" />
                <span className="truncate">{p.label}</span>
              </button>
            </li>
          ))}
          {searching && allMatches.length === 0 && (
            <li className="px-3.5 py-2 text-xs text-ride-muted">Searching Dhaka locations...</li>
          )}
        </ul>
      )}
    </div>
  );
}

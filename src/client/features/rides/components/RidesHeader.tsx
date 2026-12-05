/**
 * FRONTEND / HEADER: logo, Passenger <-> Rider/Driver switch, and the pre-seeded student profile picker.
 * Everything the app does (requests, bids, calls, chat) uses the active profile's stored name and phone.
 */
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useRideSession } from "../session";
import { Avatar } from "./parts";

export function RidesHeader() {
  const { mode, setMode, profiles, active, setActiveId } = useRideSession();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <header className="mb-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center">
          <div className="mr-2 flex h-8 w-8 items-center justify-center rounded-lg bg-ride-ink">
            <span className="font-bold text-white">U</span>
          </div>
          <span className="text-lg font-bold text-ride-ink">
            UniLink <span className="text-ride-coral">Rides &amp; Bus</span>
          </span>
        </div>

        <div className="flex rounded-full bg-ride-line p-0.5" role="tablist" aria-label="Mode">
          {(
            [
              ["passenger", "Passenger"],
              ["driver", "Rider / Driver"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={mode === id}
              onClick={() => setMode(id)}
              className={`rounded-full px-2.5 py-1 text-xs font-bold transition-all ${
                mode === id ? "bg-ride-card text-ride-ink shadow-sm" : "text-ride-muted"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {active && (
        <div ref={box} className="relative">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-haspopup="listbox"
            aria-expanded={open}
            className="flex w-full items-center gap-2.5 rounded-2xl border border-ride-line bg-ride-card px-3 py-2 text-left shadow-sm"
          >
            <Avatar name={active.name} size={32} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-bold text-ride-ink">{active.name}</span>
              <span className="block truncate text-[11px] text-ride-muted">
                Signed in as this student · {active.phone}
              </span>
            </span>
            <span className="text-[11px] font-bold text-ride-coral">Switch</span>
            <ChevronDown className={`h-4 w-4 text-ride-muted transition-transform ${open ? "rotate-180" : ""}`} />
          </button>

          {open && (
            <ul role="listbox" aria-label="Student profiles" className="absolute z-[1200] mt-1 max-h-80 w-full overflow-y-auto rounded-2xl border border-ride-line bg-ride-card py-1 shadow-xl">
              {profiles.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={p.id === active.id}
                    onClick={() => {
                      setActiveId(p.id);
                      setOpen(false);
                    }}
                    className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-ride-chip"
                  >
                    <Avatar name={p.name} size={30} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-ride-ink">{p.name}</span>
                      <span className="block truncate text-[11px] text-ride-muted">
                        {p.vehicleType ? `${p.vehicleType === "bike" ? "Bike" : "Car"} driver · ${p.vehicleModel}` : "Passenger"} · ID {p.studentId}
                      </span>
                    </span>
                    {p.id === active.id && <Check className="h-4 w-4 text-ride-ink" />}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </header>
  );
}

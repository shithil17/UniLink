import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useRideSession } from "../session-context";
import { Avatar, Rating } from "./parts";

export function RidesHeader() {
  const { mode, setMode, active } = useRideSession();
  const queryClient = useQueryClient();

  const [editing, setEditing] = useState(false);
  const [phone, setPhone] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasPhone = Boolean(active?.phone && active.phone !== "Not set");

  const startEdit = () => {
    setPhone(hasPhone && active ? active.phone : "");
    setError(null);
    setEditing(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = phone.trim();
    if (cleaned.length < 6) {
      setError("Enter a valid phone number.");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/rides/me/phone", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: cleaned }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { message?: string };
        setError(data.message ?? "Could not save phone number.");
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ["rides", "users"] });
      setEditing(false);
    } catch {
      setError("Network error. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <header className="mb-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center">
          <div className="mr-2 flex h-8 w-8 items-center justify-center rounded-lg bg-ride-ink">
            <span className="font-bold text-ride-card">U</span>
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
        <div className="rounded-2xl border border-ride-line bg-ride-card px-3 py-2 shadow-sm">
          <div className="flex w-full items-center gap-2.5">
            <Avatar name={active.name} size={32} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 truncate text-sm font-bold text-ride-ink">
                <span className="truncate">{active.name}</span>
                <Rating value={active.rating} />
              </span>
              <span className="block truncate text-[11px] text-ride-muted">
                {hasPhone ? `Signed in · ${active.phone}` : "Signed in"}
              </span>
            </span>
            {!editing && (
              <button
                type="button"
                onClick={startEdit}
                className="shrink-0 rounded-full bg-ride-chip px-2.5 py-1 text-[11px] font-bold text-ride-coral hover:opacity-85"
              >
                {hasPhone ? "Edit" : "+ Add phone"}
              </button>
            )}
          </div>

          {editing && (
            <form
              onSubmit={handleSave}
              className="mt-2.5 flex flex-col gap-1.5 border-t border-ride-line pt-2.5"
            >
              <div className="flex items-center gap-2">
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="e.g. 017XXXXXXXX"
                  autoFocus
                  className="min-w-0 flex-1 rounded-xl border border-ride-line bg-ride-bg px-2.5 py-1.5 text-xs text-ride-ink outline-none focus:border-ride-coral"
                />
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-ride-coral px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
                >
                  {saving ? "Saving..." : "Save"}
                </button>
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="rounded-xl px-2 py-1.5 text-xs font-semibold text-ride-muted hover:text-ride-ink"
                >
                  Cancel
                </button>
              </div>
              {error && <p className="text-[11px] text-red-500">{error}</p>}
            </form>
          )}
        </div>
      )}
    </header>
  );
}

/** FRONTEND / DRIVER: a student with no vehicle on file registers one before driving. */
import { Bike, Car } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { Profile, VehicleKind } from "../../../../shared/schemas/rides";
import { useRideActions } from "../hooks";
import { cardClass, inputClass, primaryBtn } from "./parts";

export interface SavedVehicle {
  vehicleModel: string;
  plateNumber: string;
}
export type Garage = Partial<Record<VehicleKind, SavedVehicle>>;

const garageKey = (userId: number) => `unilink-rides-garage-${userId}`;

export function readGarage(userId: number): Garage {
  try {
    const raw = localStorage.getItem(garageKey(userId));
    return raw ? (JSON.parse(raw) as Garage) : {};
  } catch {
    return {};
  }
}

export function saveToGarage(userId: number, kind: VehicleKind, data: SavedVehicle) {
  try {
    const next = { ...readGarage(userId), [kind]: data };
    localStorage.setItem(garageKey(userId), JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

export function VehicleSetup({
  user,
  initialType,
  onDone,
}: {
  user: Profile;
  initialType?: VehicleKind;
  onDone?: () => void;
}) {
  const { updateVehicle } = useRideActions(user.id);
  const startType: VehicleKind = initialType ?? (user.vehicleType === "car" ? "car" : "bike");

  const getSaved = (kind: VehicleKind): SavedVehicle => {
    const fromGarage = readGarage(user.id)[kind];
    if (fromGarage) return fromGarage;
    if (user.vehicleType === kind && user.vehicleModel && user.plateNumber) {
      return { vehicleModel: user.vehicleModel, plateNumber: user.plateNumber };
    }
    return { vehicleModel: "", plateNumber: "" };
  };

  const initial = getSaved(startType);
  const [vehicleType, setVehicleType] = useState<VehicleKind>(startType);
  const [vehicleModel, setModel] = useState(initial.vehicleModel);
  const [plateNumber, setPlate] = useState(initial.plateNumber);

  function pickType(kind: VehicleKind) {
    setVehicleType(kind);
    const saved = getSaved(kind);
    setModel(saved.vehicleModel);
    setPlate(saved.plateNumber);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const cleaned = { vehicleModel: vehicleModel.trim(), plateNumber: plateNumber.trim() };
    updateVehicle.mutate(
      { vehicleType, ...cleaned },
      {
        onSuccess: () => {
          saveToGarage(user.id, vehicleType, cleaned);
          onDone?.();
        },
      },
    );
  }

  return (
    <section className={cardClass}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-[10px] font-bold tracking-widest text-ride-coral">DRIVER SETUP</p>
          <h2 className="text-xl font-bold text-ride-ink">
            {onDone ? `Register ${vehicleType === "car" ? "Car" : "Bike"}` : "Add your vehicle"}
          </h2>
          <p className="mt-1 text-xs text-ride-muted">
            {onDone
              ? "Register once — next time you can switch between Bike and Car in one tap."
              : `${user.name}, you have no vehicle on file yet. Add one to accept rides and offer seats.`}
          </p>
        </div>
        {onDone && (
          <button
            type="button"
            onClick={onDone}
            className="shrink-0 rounded-full bg-ride-chip px-3 py-1 text-xs font-bold text-ride-muted hover:text-ride-ink"
          >
            Cancel
          </button>
        )}
      </div>
      <form onSubmit={submit} className="space-y-3">
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              ["bike", "Bike", Bike],
              ["car", "Car", Car],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              aria-pressed={vehicleType === id}
              onClick={() => pickType(id)}
              className={`flex items-center justify-center gap-2 rounded-2xl border py-3 text-sm font-bold transition-all ${
                vehicleType === id
                  ? "border-ride-ink bg-ride-ink text-ride-card"
                  : "border-ride-line bg-ride-card text-ride-muted hover:text-ride-ink"
              }`}
            >
              <Icon className="h-5 w-5" /> {label}
            </button>
          ))}
        </div>
        <input
          value={vehicleModel}
          onChange={(e) => setModel(e.target.value)}
          placeholder={
            vehicleType === "car" ? "Model (e.g. Toyota Allion)" : "Model (e.g. Yamaha FZS V3)"
          }
          minLength={2}
          maxLength={40}
          required
          className={inputClass}
        />
        <input
          value={plateNumber}
          onChange={(e) => setPlate(e.target.value)}
          placeholder={
            vehicleType === "car"
              ? "Plate (e.g. Dhaka Metro-GA 21-4510)"
              : "Plate (e.g. Dhaka Metro-LA 45-2193)"
          }
          minLength={4}
          maxLength={30}
          required
          className={inputClass}
        />
        <button
          type="submit"
          disabled={updateVehicle.isPending}
          className={primaryBtn + " py-3 text-sm"}
        >
          {updateVehicle.isPending ? "Saving..." : "Save vehicle"}
        </button>
      </form>
    </section>
  );
}

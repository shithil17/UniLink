/** FRONTEND / DRIVER: a student with no vehicle on file registers one before driving. */
import { Bike, Car } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { Profile, VehicleKind } from "../../../../shared/schemas/rides";
import { useRideActions } from "../hooks";
import { cardClass, inputClass, primaryBtn } from "./parts";

export function VehicleSetup({ user }: { user: Profile }) {
  const { updateVehicle } = useRideActions(user.id);
  const [vehicleType, setVehicleType] = useState<VehicleKind>("bike");
  const [vehicleModel, setModel] = useState("");
  const [plateNumber, setPlate] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    updateVehicle.mutate({ vehicleType, vehicleModel, plateNumber });
  }

  return (
    <section className={cardClass}>
      <div>
        <p className="text-[10px] font-bold tracking-widest text-ride-coral">DRIVER SETUP</p>
        <h2 className="text-xl font-bold text-ride-ink">Add your vehicle</h2>
        <p className="mt-1 text-xs text-ride-muted">
          {user.name}, you have no vehicle on file yet. Add one to accept rides and offer seats.
        </p>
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
              onClick={() => setVehicleType(id)}
              className={`flex items-center justify-center gap-2 rounded-2xl border py-3 text-sm font-bold ${
                vehicleType === id ? "border-ride-ink bg-ride-ink text-white" : "border-ride-line bg-ride-card text-ride-muted"
              }`}
            >
              <Icon className="h-5 w-5" /> {label}
            </button>
          ))}
        </div>
        <input value={vehicleModel} onChange={(e) => setModel(e.target.value)} placeholder="Model (e.g. Yamaha FZS V3)" minLength={2} maxLength={40} required className={inputClass} />
        <input value={plateNumber} onChange={(e) => setPlate(e.target.value)} placeholder="Plate (e.g. Dhaka Metro-LA 45-2193)" minLength={4} maxLength={30} required className={inputClass} />
        <button type="submit" disabled={updateVehicle.isPending} className={primaryBtn + " py-3 text-sm"}>
          Save vehicle
        </button>
      </form>
    </section>
  );
}

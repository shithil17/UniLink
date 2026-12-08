/** FRONTEND / DRIVER: the per-user vehicle garage kept in localStorage. */
import type { VehicleKind } from "../../../shared/schemas/rides";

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

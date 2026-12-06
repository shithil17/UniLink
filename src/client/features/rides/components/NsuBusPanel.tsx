/** FRONTEND: official NSU shuttle info. Tickets are booked on the NSU portal, not in this app. */
import { Bus, MapPin } from "lucide-react";

export const NSU_BUS_PORTAL_URL = "https://transport.northsouth.edu/stoppage";

const NSU_BUS_ROUTES = [
  {
    name: "Route 1: Uttara & Airport",
    stoppages: "Uttara House Building, Azampur, Airport, Khilkhet",
  },
  {
    name: "Route 2: Mirpur & Farmgate",
    stoppages: "Mirpur 10, Kazipara, Shewrapara, Agargaon, Farmgate",
  },
  {
    name: "Route 3: Dhanmondi & Mohammadpur",
    stoppages: "Dhanmondi 27, Asad Gate, Mohammadpur Bus Stand, Shyamoli",
  },
  {
    name: "Route 4: Old Dhaka & Azimpur",
    stoppages: "Azimpur, Palashi, Chankharpul, Kakrail, Malibagh",
  },
  {
    name: "Route 5: Gazipur & Tongi",
    stoppages: "Gazipur Chowrasta, Board Bazar, Cherag Ali, Tongi Station",
  },
];

export function NsuBusPanel() {
  return (
    <div className="space-y-3 rounded-2xl border border-ride-line bg-ride-bg p-4">
      <div className="flex items-center justify-between border-b border-ride-line pb-2">
        <span className="flex items-center gap-1.5 text-xs font-bold text-ride-ink">
          <Bus className="h-4 w-4 text-ride-coral" /> NSU Bus Routes &amp; Stoppages
        </span>
        <span className="rounded-full bg-ride-coral/10 px-2 py-0.5 text-[10px] font-bold text-ride-coral">
          Official
        </span>
      </div>
      <div className="max-h-48 space-y-2 overflow-y-auto pr-1 text-xs">
        {NSU_BUS_ROUTES.map((route) => (
          <div key={route.name} className="rounded-xl border border-ride-line bg-ride-card p-2.5">
            <p className="flex items-center gap-1 font-bold text-ride-ink">
              <MapPin className="h-3.5 w-3.5 text-ride-coral" /> {route.name}
            </p>
            <p className="mt-0.5 pl-4 text-[11px] text-ride-muted">{route.stoppages}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

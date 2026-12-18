import { describe, expect, it } from "vite-plus/test";
import { findAreaIds } from "../../../shared/rideAreas";
import { formatDhaka } from "../../../shared/rideGeo";
import { createFakeGeminiContentAdapter } from "../../adapters/autopilotGemini";
import { buildDraft, parseWithBuiltIn } from "./autopilotAi";

// Sun 13 Dec 2026, 11:21 PM in Dhaka (17:21 UTC).
const NOW = Date.UTC(2026, 11, 13, 17, 21);

describe("Auto-Pilot built-in parser", () => {
  it("reads a Banglish driver rule: area, min fare, ride type, evening time", () => {
    const d = parseWithBuiltIn("driver", "Sondha 6 tai Uttara 170+ bike auto accept", NOW);
    expect(d.destinationAreaIds).toEqual(["uttara"]);
    expect(d).toMatchObject({
      fareBdt: 170,
      fareMode: "min",
      rideType: "bike",
      actionMode: "auto_accept",
    });
    // 6 PM today has passed at 11:21 PM, so it is tomorrow's 6 PM (window = +-30 min).
    expect(formatDhaka(d.windowStartEpoch!)).toBe("Mon 14 Dec, 5:30 PM");
    expect(formatDhaka(d.windowEndEpoch!)).toBe("Mon 14 Dec, 6:30 PM");
  });

  it("reads sectors and a fixed-fare bid", () => {
    const d = parseWithBuiltIn("driver", "Uttara sector 3, 4, 5 200 taka fixed bid", NOW);
    expect(d.sectors).toEqual(["3", "4", "5"]);
    expect(d).toMatchObject({ fareBdt: 200, fareMode: "fixed", actionMode: "auto_bid" });
  });

  it("does not read 'দরকার' (need) or 'সুন্দর' as a bid keyword", () => {
    expect(parseWithBuiltIn("driver", "উত্তরা ride দরকার 170+ bike", NOW).actionMode).toBe(
      "auto_accept",
    );
    expect(parseWithBuiltIn("driver", "সুন্দর উত্তরা 170+ bike", NOW).actionMode).toBe("auto_accept");
    expect(parseWithBuiltIn("driver", "উত্তরা 170 টাকা দর", NOW).actionMode).toBe("auto_bid");
  });

  it("matches Bangla area names whichever way 'য়' was typed", () => {
    expect(findAreaIds("এয়ারপোর্ট যাবো")).toEqual(["airport"]); // য + nukta
    expect(findAreaIds("এয়ারপোর্ট যাবো")).toEqual(["airport"]); // precomposed U+09DF
  });

  it("puts 'kal raat 12 tay' at the midnight after tomorrow, not tonight", () => {
    const d = parseWithBuiltIn("passenger", "kal raat 12 tay uttara", NOW);
    expect(formatDhaka(d.scheduledAt!)).toBe("Tue 15 Dec, 12:00 AM");
  });

  it("defaults a passenger pickup to NSU and a missing time to now", () => {
    const d = parseWithBuiltIn("passenger", "Gulshan jabo, bike, 150 er moddhe", NOW);
    expect(d).toMatchObject({
      pickupAreaIds: ["nsu"],
      destinationAreaIds: ["gulshan"],
      fareBdt: 150,
      fareMode: "max",
      isNow: true,
    });
  });

  it("reads Bangla speech-to-text output (digits, suffixes, টাকার মধ্যে)", () => {
    const d = parseWithBuiltIn("passenger", "কাল সকাল ৮টায় উত্তরা যাবো গাড়িতে ১৫০ টাকার মধ্যে", NOW);
    expect(d).toMatchObject({ destinationAreaIds: ["uttara"], rideType: "car", fareBdt: 150 });
    expect(formatDhaka(d.scheduledAt!)).toBe("Mon 14 Dec, 8:00 AM");
  });

  it("refuses a command it cannot understand", () => {
    expect(() => parseWithBuiltIn("driver", "hello there", NOW)).toThrow();
  });

  it("builds a draft from the Gemini adapter's JSON without touching the network", async () => {
    const d = await buildDraft(
      { GEMINI_API_KEY: "test-key" },
      { role: "driver", text: "kal sondha 6 tay uttara" },
      NOW,
      createFakeGeminiContentAdapter(),
    );
    expect(d.destinationAreaIds).toEqual(["uttara"]);
    expect(d.rideType).toBe("bike");
  });
});

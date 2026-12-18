import { describe, expect, it } from "vite-plus/test";
import { countItems, filterHelp, helpSections, type HelpSection } from "./helpContent";

const sections: HelpSection[] = [
  {
    id: "a",
    title: "Privacy",
    items: [
      { q: "Who sees my ID?", a: "No one." },
      { q: "Phone numbers", a: "Only after a reveal." },
    ],
  },
  {
    id: "b",
    title: "Routine",
    items: [{ q: "Where do classes come from?", a: "You add them." }],
  },
];

describe("filterHelp", () => {
  it("returns every section for a blank query", () => {
    expect(filterHelp(sections, "   ")).toEqual(sections);
  });

  it("keeps a whole section when its title matches, ignoring case", () => {
    expect(filterHelp(sections, "PRIVACY")).toEqual([sections[0]]);
  });

  it("keeps only the matching questions, searching answers too", () => {
    const result = filterHelp(sections, "reveal");
    expect(result).toHaveLength(1);
    expect(result[0].items.map((i) => i.q)).toEqual(["Phone numbers"]);
  });

  it("drops sections with no match and returns nothing when nothing matches", () => {
    expect(filterHelp(sections, "classes").map((s) => s.id)).toEqual(["b"]);
    expect(filterHelp(sections, "marketplace")).toEqual([]);
  });

  it("does not change the sections it was given", () => {
    filterHelp(sections, "reveal");
    expect(sections[0].items).toHaveLength(2);
  });
});

describe("helpSections", () => {
  it("has unique anchors and no empty topic", () => {
    const ids = helpSections.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const section of helpSections) expect(section.items.length).toBeGreaterThan(0);
  });

  it("counts questions across sections", () => {
    expect(countItems(sections)).toBe(3);
  });
});

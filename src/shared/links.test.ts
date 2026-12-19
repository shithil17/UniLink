import { describe, expect, it } from "vite-plus/test";
import { runRules } from "../server/moderation/rules";
import { clickableLinks, findLinks, LINK_TLDS } from "./links";

const texts = (body: string) => clickableLinks(body).map((l) => body.slice(l.start, l.end));
const hrefs = (body: string) => clickableLinks(body).map((l) => l.href);

describe("clickableLinks", () => {
  it("links https, www. and bare addresses, keeping the text as typed", () => {
    expect(texts("https://example.com/a www.nsu.edu drive.google.com/file/d/1")).toEqual([
      "https://example.com/a",
      "www.nsu.edu",
      "drive.google.com/file/d/1",
    ]);
    expect(hrefs("www.nsu.edu")).toEqual(["https://www.nsu.edu/"]);
  });

  it("does not link file names, email addresses, http, shorteners or other refused links", () => {
    expect(LINK_TLDS).not.toContain("py");
    for (const text of [
      "main.py",
      "someone@www.nsu.edu",
      "a@nsu.edu",
      "me.co@x.com",
      "http://example.com",
      "https://bit.ly/abc",
      "https://127.0.0.1/x",
      "https://user:pw@example.com",
    ]) {
      expect(clickableLinks(text), text).toEqual([]);
    }
  });

  it("leaves trailing punctuation outside the link", () => {
    const body = "see www.nsu.edu, or nsu.edu/x?! (example.com).";
    expect(texts(body)).toEqual(["www.nsu.edu", "nsu.edu/x", "example.com"]);
  });
});

describe("brackets and quotes", () => {
  it("finds a link with a balanced bracket group whole, and leaves an outer bracket out", () => {
    expect(
      texts("https://en.wikipedia.org/wiki/Foo_(bar) en.wikipedia.org/wiki/Foo_(bar)"),
    ).toEqual(["https://en.wikipedia.org/wiki/Foo_(bar)", "en.wikipedia.org/wiki/Foo_(bar)"]);
    expect(texts("(www.nsu.edu) (https://example.com/a_(b)).")).toEqual([
      "www.nsu.edu",
      "https://example.com/a_(b)",
    ]);
  });

  it("leaves smart quotes and an ellipsis after a link outside it", () => {
    expect(texts("“www.nsu.edu” ‘nsu.edu’ https://example.com/a…")).toEqual([
      "www.nsu.edu",
      "nsu.edu",
      "https://example.com/a",
    ]);
  });

  it("stays fast on a long run of open brackets after a link", () => {
    const started = performance.now();
    findLinks(`https://example.com/a ${"(".repeat(4000)}`);
    findLinks(`example.com/a${"(".repeat(4000)}`);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("does not let brackets change a refused link into a passing one", () => {
    for (const text of ["https://bit.ly/(x)", "http://example.com/(x)"]) {
      expect(clickableLinks(text), text).toEqual([]);
      expect(
        runRules({ texts: [text] }).flags.some((f) => f.rule === "url"),
        text,
      ).toBe(true);
    }
  });

  it("still flags a student ID in brackets in an untrusted link's path", () => {
    const flags = runRules({ texts: ["https://example.com/a_(2212345042)"] }).flags;
    expect(flags.some((f) => f.rule === "student_id")).toBe(true);
  });
});

describe("what is clickable is what was screened", () => {
  const samples = [
    "see https://www.northsouth.edu/x.pdf, ok? (www.nsu.edu).",
    "drive.google.com/file/d/1 and main.py",
    "mail someone@www.nsu.edu or a@nsu.edu",
    "http://example.com and https://bit.ly/abc",
    "https://example.com/@ann_1/profile",
    "facebook.com/groups/123/posts/456.",
    "no links here, just 2.5 and e.g. this",
  ];

  it("every clickable link is a link the rules step found and passed", () => {
    for (const text of samples) {
      const found = findLinks(text);
      for (const link of clickableLinks(text)) {
        expect(found).toContainEqual(link);
        expect(link.problem).toBeNull();
      }
      // A refused link stays refused: the rules step flags exactly when some found link has a problem.
      const refused = found.some((l) => l.problem !== null);
      expect(
        runRules({ texts: [text] }).flags.some((f) => f.rule === "url"),
        text,
      ).toBe(refused);
    }
  });
});

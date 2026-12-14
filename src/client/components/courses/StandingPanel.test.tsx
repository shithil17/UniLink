// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { AcademicStanding } from "../../../shared/schemas/attempts";
import { StandingView } from "./StandingPanel";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/courses?view=planner">{children}</a>,
}));

afterEach(cleanup);

const probation: AcademicStanding = {
  status: "probation",
  cgpa: 5 / 3,
  line: 2,
  margin: 5 / 3 - 2,
  termsBelow: 2,
  recovery: { termCredits: 12, average: 2.25, creditsAtA: 2 },
  history: [
    { term: { year: 2025, season: "spring" }, termGpa: 1.5, cgpa: 1.5, below: true },
    { term: { year: 2025, season: "fall" }, termGpa: 2, cgpa: 5 / 3, below: true },
  ],
};

describe("StandingView", () => {
  it("names probation in words, with the gap, the run of terms and what next term needs", () => {
    render(<StandingView standing={probation} />);
    expect(screen.getByText("On probation")).toBeTruthy();
    expect(screen.getByText(/0\.33 below the 2\.00 probation line/)).toBeTruthy();
    expect(screen.getByText(/under the line for 2 terms in a row/)).toBeTruthy();
    expect(screen.getByText("Average 2.25 or better")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Try it in the Planner" })).toBeTruthy();
    // Newest term first.
    const terms = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(terms[0]).toMatch(/^Fall 2025/);
    expect(screen.getAllByText("Below")).toHaveLength(2);
  });

  it("shows good standing without a recovery plan", () => {
    render(
      <StandingView
        standing={{
          ...probation,
          status: "clear",
          cgpa: 3.1,
          margin: 1.1,
          termsBelow: 0,
          recovery: null,
          history: [],
        }}
      />,
    );
    expect(screen.getByText("Good standing")).toBeTruthy();
    expect(screen.getByText(/1\.10 above/)).toBeTruthy();
    expect(screen.queryByText("Try it in the Planner")).toBeNull();
  });

  it("asks for a graded course before it has a CGPA", () => {
    render(
      <StandingView
        standing={{
          ...probation,
          status: "none",
          cgpa: null,
          margin: null,
          termsBelow: 0,
          recovery: null,
          history: [],
        }}
      />,
    );
    expect(screen.getByText(/Record a graded course/)).toBeTruthy();
    expect(screen.queryByText("On probation")).toBeNull();
  });
});

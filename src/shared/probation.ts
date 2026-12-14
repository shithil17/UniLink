// Academic standing: whether a student's CGPA is under NSU's probation line, how close it is, how it
// moved term by term, and what one more term would need to clear it. Pure, so the server builds it
// and tests check it without a database.

import { courseRecords } from "./courseRecords.ts";
import { cgpa, gradedCredits } from "./grading.ts";
import type { CourseMap } from "./schemas/courses.ts";

/** NSU puts a student on probation while their CGPA is below this. */
export const PROBATION_CGPA = 2.0;
/** Within this much above the line, the student is warned before they fall under it. */
export const PROBATION_NEAR_MARGIN = 0.25;
/** A normal full-time term's credits: the recovery estimate assumes one term of this many. */
export const PROBATION_TERM_CREDITS = 12;
/** The best grade point on the NSU scale: an A. */
const TOP_POINTS = 4.0;

export type Season = "spring" | "summer" | "fall";
export type TermRef = { year: number; season: Season };

/** One recorded attempt, as the standing needs it. Attempts without a term count now but have no place in the history. */
export type StandingAttempt = { courseCode: string; grade: string; term: TermRef | null };

export type StandingStatus = "none" | "clear" | "near" | "probation";

export type TermStanding = {
  term: TermRef;
  /** GPA of that term's own attempts, or null when none of them is graded. */
  termGpa: number | null;
  /** CGPA counting every dated attempt up to and including that term. */
  cgpa: number | null;
  below: boolean;
};

export type Standing = {
  status: StandingStatus;
  cgpa: number | null;
  line: number;
  /** CGPA minus the line: negative while on probation. Null with no CGPA. */
  margin: number | null;
  /** Terms in a row, newest back, that ended with the CGPA below the line. */
  termsBelow: number;
  /**
   * Only while on probation. `average` is the GPA one term of `termCredits` new credits would need
   * to lift the CGPA back to the line, or null when even straight A's are not enough in one term;
   * `creditsAtA` is how many new credits of A's it takes.
   */
  recovery: { termCredits: number; average: number | null; creditsAtA: number } | null;
  /** Dated terms, oldest first. */
  history: TermStanding[];
};

export type StandingRules = { line: number; nearMargin: number; termCredits: number };

export const NSU_PROBATION_RULES: StandingRules = {
  line: PROBATION_CGPA,
  nearMargin: PROBATION_NEAR_MARGIN,
  termCredits: PROBATION_TERM_CREDITS,
};

const SEASON_ORDER: Record<Season, number> = { spring: 0, summer: 1, fall: 2 };

/** Sorts terms oldest first: by year, then spring, summer, fall. */
export const compareTerms = (a: TermRef, b: TermRef) =>
  a.year - b.year || SEASON_ORDER[a.season] - SEASON_ORDER[b.season];

/** Rounds away float noise so 1.9999999 is not reported as below 2.00. */
const tidy = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * The student's standing against the probation line. CGPA is the same figure the summary shows:
 * each course's best grade, F as 0.0, no I, W, waived, non-credit or excluded course.
 */
export function academicStanding(
  map: CourseMap,
  attempts: readonly StandingAttempt[],
  rules: StandingRules = NSU_PROBATION_RULES,
): Standing {
  const records = courseRecords(map, attempts);
  const current = cgpa(records);
  const history = termHistory(map, attempts, rules.line);

  if (current === null) {
    return {
      status: "none",
      cgpa: null,
      line: rules.line,
      margin: null,
      termsBelow: 0,
      recovery: null,
      history,
    };
  }

  const margin = tidy(current - rules.line);
  const status: StandingStatus =
    margin < 0 ? "probation" : margin < rules.nearMargin ? "near" : "clear";

  let termsBelow = 0;
  for (let i = history.length - 1; i >= 0 && history[i]?.below; i--) termsBelow++;

  return {
    status,
    cgpa: current,
    line: rules.line,
    margin,
    termsBelow,
    recovery: status === "probation" ? recoveryPlan(current, gradedCredits(records), rules) : null,
    history,
  };
}

/** Cumulative CGPA and term GPA after each dated term, oldest first. */
function termHistory(
  map: CourseMap,
  attempts: readonly StandingAttempt[],
  line: number,
): TermStanding[] {
  const dated = attempts.filter((a): a is StandingAttempt & { term: TermRef } => a.term !== null);
  const terms: TermRef[] = [];
  for (const a of dated) {
    if (!terms.some((t) => compareTerms(t, a.term) === 0)) terms.push(a.term);
  }
  terms.sort(compareTerms);

  return terms.map((term) => {
    const upTo = dated.filter((a) => compareTerms(a.term, term) <= 0);
    const within = dated.filter((a) => compareTerms(a.term, term) === 0);
    const cumulative = cgpa(courseRecords(map, upTo));
    return {
      term,
      termGpa: cgpa(courseRecords(map, within)),
      cgpa: cumulative,
      below: cumulative !== null && tidy(cumulative) < line,
    };
  });
}

/**
 * What new credits would lift the CGPA from `current` over `credits` graded credits back to the line.
 * Solves (current * credits + average * k) / (credits + k) = line for `average` with k one term, and
 * for k with an average of 4.00. New courses only: a retake replaces a low grade, so it usually needs less.
 */
export function recoveryPlan(
  current: number,
  credits: number,
  rules: StandingRules = NSU_PROBATION_RULES,
): { termCredits: number; average: number | null; creditsAtA: number } {
  const shortfall = rules.line * credits - current * credits;
  const k = rules.termCredits;
  // Rounded up to the hundredth: a requirement shown as 2.42 when it is 2.425 would fall short.
  const average = Math.ceil(tidy((rules.line * (credits + k) - current * credits) / k) * 100) / 100;
  return {
    termCredits: k,
    average: average <= TOP_POINTS ? Math.max(average, 0) : null,
    creditsAtA: Math.ceil(tidy(shortfall / (TOP_POINTS - rules.line))),
  };
}

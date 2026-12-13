import { bestAttempt, canRetake, gradePoints } from "../../../shared/grading";
import type { CoachIntent } from "../../../shared/schemas/coach";

export interface CoachData {
  priorCredits: number;
  priorCgpa: number;
  target: number;
  defaultProjectionCredits: number;
  attempts: { course_code: string; grade: string; grade_point: number; credits: number }[];
  enrolled: { code: string; credits: number }[];
  saved: { retake_course_code: string; new_course_code: string; winner: string }[];
}

/** "Can I reach 3.50?" is a target question, even when it also mentions the semester. */
export function withGoal(ask: CoachIntent, question: string): CoachIntent {
  const q = question.toLowerCase().replace(/[০-৯]/g, (d) => String("০১২৩৪৫৬৭৮৯".indexOf(d)));
  const goal = Number(q.match(/(?<![\d.])([23]\.\d{1,2}|4\.0{1,2})(?!\d)/)?.[1]);
  const wants =
    /চাই|করতে|সম্ভব|পসিবল|লাগবে|টার্গেট|possible|korte|chai|lagbe|target|want|need|reach/.test(q);
  if (!goal || !wants || ask.courses.length) return ask;
  return { ...ask, intent: "target", target: goal };
}

/** Keyword reading, used when the model is unavailable. */
export function readByRules(question: string): CoachIntent {
  const q = question.toLowerCase();
  const courses = [...q.matchAll(/\b([a-z]{3})\s?-?(\d{3})\b/g)].map((m) => ({
    code: m[1] + m[2],
  }));
  const has = (re: RegExp) => re.test(q);
  const intent: CoachIntent["intent"] =
    courses.length || has(/compar|তুলনা/)
      ? "compare"
      : has(/waiver|ওয়েভার|ওয়েভার/)
        ? "waiver"
        : has(/rule|policy|niyom|নিয়ম|নিয়ম/)
          ? "rules"
          : has(/retake|রিটেক/)
            ? "best_retake"
            : has(/target|lagbe|need|টার্গেট|লাগবে/)
              ? "target"
              : has(/saved|সেভ/)
                ? "saved"
                : has(/history|result|ager|আগের|রেজাল্ট/)
                  ? "history"
                  : has(/enrol|semester|সেমিস্টার/)
                    ? "enrolled"
                    : has(/cgpa|gpa|credit|সিজিপিএ|ক্রেডিট/)
                      ? "overview"
                      : "unknown";
  const bangla = has(/[\u0980-\u09ff]|\b(ami|amar|koto|ki|kon|hobe|korbo|kore|lagbe|bhalo|valo)\b/);
  return { intent, courses, bangla, target: null };
}

export function coachReply(ask: CoachIntent, data: CoachData, bn: boolean): string {
  const say = (en: string, bangla: string) => (bn ? bangla : en);
  const byCourse = new Map<string, CoachData["attempts"]>();
  for (const attempt of data.attempts) {
    const code = attempt.course_code.toUpperCase();
    const history = byCourse.get(code) ?? [];
    history.push(attempt);
    byCourse.set(code, history);
  }
  const best = new Map<string, CoachData["attempts"][number]>();
  for (const [code, history] of byCourse) {
    const graded = bestAttempt(history);
    if (graded) best.set(code, graded);
  }
  const gradedAttempts = [...best.values()];
  const credits =
    data.priorCredits + gradedAttempts.reduce((sum, attempt) => sum + attempt.credits, 0);
  const points =
    data.priorCredits * data.priorCgpa +
    gradedAttempts.reduce(
      (sum, attempt) => sum + (gradePoints(attempt.grade) ?? 0) * attempt.credits,
      0,
    );
  const now = credits ? points / credits : 0;
  const f = (n: number) => n.toFixed(2);
  const signed = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(3)}`;

  const retakes = gradedAttempts
    .filter((attempt) => canRetake(byCourse.get(attempt.course_code.toUpperCase()) ?? []))
    .sort(
      (a, b) =>
        (4 - (gradePoints(b.grade) ?? 0)) * b.credits -
        (4 - (gradePoints(a.grade) ?? 0)) * a.credits,
    );
  const retakeGain = (cur: number, to: number, cr: number) =>
    credits ? ((to - cur) * cr) / credits : 0;
  const summary = say(
    `Your CGPA is ${f(now)} over ${credits} credits.`,
    `আপনার CGPA ${f(now)} (${credits} ক্রেডিট)।`,
  );

  if (ask.intent === "compare") {
    if (!ask.courses.length)
      return say(
        "Which courses? Write codes like ENG103 and CSE445.",
        "কোন কোর্সগুলো? ENG103, CSE445-এর মতো কোড লিখুন।",
      );
    const options = ask.courses.map((c) => {
      const code = c.code.toUpperCase().replace(/[^A-Z0-9]/g, "");
      const past = best.get(code);
      const history = byCourse.get(code);
      const current = past
        ? gradePoints(past.grade)
        : c.currentGrade
          ? gradePoints(c.currentGrade)
          : null;
      const grade =
        c.expectedGrade && gradePoints(c.expectedGrade) !== null ? c.expectedGrade : "A";
      const gp = gradePoints(grade) ?? 4;
      const cr =
        past?.credits ?? data.enrolled.find((e) => e.code.toUpperCase() === code)?.credits ?? 3;
      if (history || c.currentGrade || past) {
        const ruleHistory = history ?? (c.currentGrade ? [{ grade: c.currentGrade }] : []);
        const allowed = canRetake(ruleHistory);
        let gain = 0;
        if (allowed) {
          if (past && current !== null) {
            gain = Math.max(0, retakeGain(current, gp, cr));
          } else if (current !== null) {
            gain = (points + gp * cr) / (credits + cr) - (points + current * cr) / (credits + cr);
          } else if (credits + cr > 0) {
            gain = (points + gp * cr) / (credits + cr) - now;
          }
        }
        const line = allowed
          ? say(
              `${code} retake with ${grade} (${cr} cr): ${signed(gain)}`,
              `${code} রিটেকে ${grade} পেলে (${cr} ক্রেডিট): ${signed(gain)}`,
            )
          : say(
              `${code}: cannot be retaken (B+ or higher)`,
              `${code}: রিটেক করা যাবে না (B+ বা বেশি আছে)`,
            );
        return { code, gain, line };
      }
      const gain = (points + gp * cr) / (credits + cr) - now;
      return {
        code,
        gain,
        line: say(
          `${code} as a new course with ${grade} (${cr} cr): ${signed(gain)}`,
          `${code} নতুন কোর্স হিসেবে ${grade} পেলে (${cr} ক্রেডিট): ${signed(gain)}`,
        ),
      };
    });
    const [top, second] = [...options].sort((a, b) => b.gain - a.gain);
    const verdict =
      second && top.gain - second.gain > 0.0005
        ? say(`\n${top.code} helps your CGPA more.`, `\nCGPA-র জন্য ${top.code} বেশি ভালো।`)
        : second
          ? say("\nBoth have the same effect.", "\nদুটোর প্রভাব সমান।")
          : "";
    const note = options.some(
      (_, i) => !byCourse.has(options[i].code) && !ask.courses[i].currentGrade,
    )
      ? say(
          "\nCourses not in your attempt history count as new. For a retake, tell me the old grade.",
          "\nAttempt history-তে না থাকা কোর্স নতুন ধরা হয়েছে। রিটেক হলে আগের গ্রেডটা বলুন।",
        )
      : "";
    return `${summary}\n${options.map((o) => o.line).join("\n")}${verdict}${note}`;
  }

  if (ask.intent === "best_retake") {
    if (!retakes.length)
      return say(
        "No course below B+ is in your attempt history.",
        "আপনার attempt history-তে B+-এর নিচে কোনো কোর্স নেই।",
      );
    const list = retakes
      .slice(0, 3)
      .map((a, i) => {
        const current = gradePoints(a.grade) ?? 0;
        return `${i + 1}. ${a.course_code} (${a.grade}): ${signed(retakeGain(current, 4, a.credits))}`;
      })
      .join("\n");
    return say(`Best retakes if you get an A:\n${list}`, `A পেলে সবচেয়ে লাভজনক রিটেক:\n${list}`);
  }

  if (ask.intent === "target" || ask.intent === "waiver") {
    const goal = ask.intent === "waiver" ? 3.5 : (ask.target ?? data.target);
    if (now >= goal)
      return `${summary} ${say(`You already meet ${f(goal)}.`, `${f(goal)} ইতিমধ্যে অর্জিত।`)}`;
    const next = data.enrolled.reduce((s, c) => s + c.credits, 0) || data.defaultProjectionCredits;
    const need = (goal * (credits + next) - points) / next;
    const max = (points + 4 * next) / (credits + next);
    return `${summary}\n${
      need > 4
        ? say(
            `No, ${f(goal)} is not possible with these ${next} credits. Even all A grades give at most ${f(max)}. A retake can close more of the gap.`,
            `না, এই ${next} ক্রেডিটে ${f(goal)} সম্ভব না। সব কোর্সে A পেলেও সর্বোচ্চ ${f(max)} হবে। রিটেক করলে ঘাটতি আরও কমতে পারে।`,
          )
        : say(
            `Yes, it is possible. You need GPA ${f(need)} over ${next} credits to reach ${f(goal)}.`,
            `হ্যাঁ, সম্ভব। ${f(goal)} পেতে ${next} ক্রেডিটে GPA ${f(need)} লাগবে।`,
          )
    }`;
  }

  if (ask.intent === "history")
    return data.attempts.length
      ? data.attempts.map((a) => `${a.course_code}: ${a.grade}`).join("\n")
      : say("No attempts recorded yet.", "এখনও কোনো attempt যোগ করা হয়নি।");
  if (ask.intent === "enrolled")
    return data.enrolled.length
      ? data.enrolled.map((c) => `${c.code} (${c.credits} cr)`).join("\n")
      : say("No courses enrolled this semester.", "এই সেমিস্টারে কোনো কোর্স নেই।");
  if (ask.intent === "saved")
    return data.saved.length
      ? data.saved
          .map((c) => `${c.retake_course_code} vs ${c.new_course_code}: ${c.winner}`)
          .join("\n")
      : say("No saved comparisons yet.", "কোনো সেভ করা comparison নেই।");
  if (ask.intent === "rules")
    return say(
      "You can retake only below B+. The best grade counts. F counts in CGPA but earns no credit. I and W are excluded.",
      "B+-এর নিচে হলেই রিটেক করা যায়। সেরা গ্রেডটা গোনা হয়। F CGPA-তে গোনা হয়, কিন্তু ক্রেডিট দেয় না। I ও W বাদ থাকে।",
    );
  if (ask.intent === "overview") return `${summary} ${say("Target", "টার্গেট")}: ${f(data.target)}`;
  return say(
    "I can answer about your CGPA, retakes, course comparisons, target, waiver, courses and rules.",
    "আমি CGPA, রিটেক, কোর্স তুলনা, টার্গেট, ওয়েভার, কোর্স আর নিয়ম নিয়ে উত্তর দিতে পারি।",
  );
}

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

const WORD_DIGITS: [string, number][] = [
  ["জিরো|শূন্য|zero", 0],
  ["ওয়ান|এক|one", 1],
  ["টু|দুই|two", 2],
  ["থ্রি|তিন|three", 3],
  ["ফোর|চার|four", 4],
  ["ফাইভ|পাঁচ|five", 5],
  ["সিক্স|ছয়|six", 6],
  ["সেভেন|সাত|seven", 7],
  ["এইট|আট|eight", 8],
  ["নাইন|নয়|nine", 9],
];
const DEPARTMENTS: [string, string][] = [
  ["ইংলিশ|ইংরেজি|english", "eng"],
  ["সি\\s?এস\\s?(?:ই|সি)|সি\\s?ও\\s?সি|cse|csc", "cse"],
  ["ম্যাথ|ম্যাট|math", "mat"],
  ["ফিজিক্স|physics", "phy"],
  ["ই\\s?ই\\s?ই", "eee"],
  ["বি\\s?বি\\s?এ", "bba"],
  ["কেমিস্ট্রি|chemistry", "che"],
  ["বায়োলজি|biology", "bio"],
  ["ইকোনমিক্স|economics", "eco"],
  ["হিস্ট্রি|ইতিহাস|history", "his"],
  ["বাংলা", "ben"],
  ["ফিলোসফি|philosophy", "phi"],
  ["সোশিওলজি|sociology", "soc"],
  ["পলিটিক্যাল\\s?সায়েন্স", "pol"],
  ["এনভায়রনমেন্ট|environment", "env"],
  ["অ্যাকাউন্টিং|একাউন্টিং|accounting", "act"],
  ["ফিন্যান্স|finance", "fin"],
  ["ম্যানেজমেন্ট|management", "mgt"],
  ["মার্কেটিং|marketing", "mkt"],
  ["সাইকোলজি|psychology", "psy"],
  ["মাইক্রোবায়োলজি|microbiology", "mic"],
  ["ই\\s?টি\\s?ই", "ete"],
  ["আর্কিটেকচার|architecture", "arc"],
];

/** Spoken course codes ("সিএসই ফোর ফোর ফাইভ", "ইংলিশ ওয়ান ও থ্রি") become "cse 4 4 5", "eng 1 0 3". */
function spoken(question: string): string {
  let q = question.toLowerCase().replace(/[০-৯]/g, (d) => String("০১২৩৪৫৬৭৮৯".indexOf(d)));
  for (const [words, digit] of WORD_DIGITS)
    q = q.replace(new RegExp(`(${words})`, "g"), ` ${digit} `);
  q = q.replace(/(?<=\d\s+)ও(?=\s+\d)/g, "0");
  // "বি প্লাস", "এ মাইনাস", "b plus" become the marker @B+, @A-.
  for (const [words, code] of DEPARTMENTS)
    q = q.replace(new RegExp(`(${words})`, "g"), ` ${code} `);
  q = q.replace(
    /(?<![a-z\u0980-\u09ff])(এ|বি|সি|ডি|a|b|c|d)\s*(প্লাস|plus|\+|মাইনাস|minus|-)/g,
    (_m, letter: string, sign: string) => {
      const base = { এ: "A", বি: "B", সি: "C", ডি: "D" }[letter] ?? letter.toUpperCase();
      const plus = /প্লাস|plus|\+/.test(sign);
      return ` @${base === "A" && plus ? "A" : base + (plus ? "+" : "-")} `;
    },
  );
  return q;
}

export const normCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

function codesIn(question: string, known: string[] = []): string[] {
  const q = spoken(question);
  const found = [...q.matchAll(/(?<![a-z])([a-z]{3})\s*-?\s*(\d)\s*(\d)\s*(\d)(?!\d)/g)].map((m) =>
    normCode(m[1] + m[2] + m[3] + m[4]),
  );
  // "445" alone: match it against the student's own courses.
  for (const m of q.replace(/(\d)\s+(?=\d)/g, "$1").matchAll(/(?<![\d.])(\d{3})(?!\d)/g))
    for (const code of known) if (code.endsWith(m[1]) && !found.includes(code)) found.push(code);
  return [...new Set(found)].slice(0, 4);
}

const CODE_RE = /(?<![a-z])([a-z]{3})\s*-?\s*(\d)\s*(\d)\s*(\d)(?!\d)/g;

/** The grade spoken right after each course code: "csc 215 বি প্লাস" gives CSE215 → B+. */
function gradesIn(question: string): Map<string, string> {
  const q = spoken(question);
  const hits = [...q.matchAll(CODE_RE)];
  const out = new Map<string, string>();
  hits.forEach((m, i) => {
    const end = (m.index ?? 0) + m[0].length;
    const grade = q.slice(end, hits[i + 1]?.index ?? q.length).match(/@([A-DF][+-]?)/);
    if (grade) out.set(normCode(m[1] + m[2] + m[3] + m[4]), grade[1]);
  });
  return out;
}

/** Adds course codes the model missed, so Bangla speech works even when the model is off. */
export function withCourses(ask: CoachIntent, question: string, known: string[]): CoachIntent {
  const found = codesIn(question, known);
  // The model may copy a misheard code ("CSC215"). The code read from the question wins when the three digits match.
  const courses: CoachIntent["courses"] = [];
  for (const c of ask.courses) {
    const raw = normCode(c.code);
    const code = found.find((f) => f.slice(-3) === raw.slice(-3)) ?? raw;
    const same = courses.find((x) => x.code === code);
    if (same) {
      same.currentGrade ??= c.currentGrade;
      same.expectedGrade ??= c.expectedGrade;
    } else courses.push({ ...c, code });
  }
  for (const code of found) if (!courses.some((c) => c.code === code)) courses.push({ code });
  const spokenGrades = gradesIn(question);
  for (const c of courses) c.expectedGrade ??= spokenGrades.get(c.code);
  const open = ["unknown", "overview", "enrolled", "compare"].includes(ask.intent);
  const allGraded = courses.length > 0 && courses.every((c) => c.expectedGrade);
  const wantsComparison = /compar|তুলনা|which|kon\s?ta|কোনটা|better|ভালো|bhalo|বেশি|highest/i.test(
    question,
  );
  const intent =
    courses.length && open
      ? allGraded && !wantsComparison
        ? "whatif"
        : ask.intent === "compare" || !allGraded
          ? "compare"
          : ask.intent
      : ask.intent;
  return { ...ask, intent, courses: courses.slice(0, 4) };
}

/** Keyword reading, used when the model is unavailable. */
export function readByRules(question: string): CoachIntent {
  const q = question.toLowerCase();
  const courses = codesIn(question).map((code) => ({ code }));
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
  // Best graded attempt per course, as the retake rule requires. I, W and waived attempts are ignored.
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

  if (ask.intent === "whatif") {
    const picked = ask.courses.filter(
      (c) => c.expectedGrade && gradePoints(c.expectedGrade.toUpperCase()) !== null,
    );
    if (!picked.length)
      return say(
        "Tell me the grade you expect in each course, for example CSE225 B+ and CSE445 A-.",
        "প্রতিটা কোর্সে কোন গ্রেড পাবেন বলুন, যেমন CSE225-এ B+ আর CSE445-এ A-।",
      );
    let p = points;
    let cr = credits;
    const lines = picked.map((c) => {
      const code = normCode(c.code);
      const grade = (c.expectedGrade ?? "").toUpperCase();
      const gp = gradePoints(grade) ?? 0;
      const past = best.get(code);
      const crd =
        past?.credits ?? data.enrolled.find((e) => normCode(e.code) === code)?.credits ?? 3;
      if (!past) {
        p += gp * crd;
        cr += crd;
        return say(`${code} (new, ${crd} cr): ${grade}`, `${code} (নতুন, ${crd} ক্রেডিট): ${grade}`);
      }
      if (!canRetake(byCourse.get(code) ?? []))
        return say(
          `${code}: cannot be retaken, so it is left out`,
          `${code}: রিটেক করা যায় না, তাই বাদ দিলাম`,
        );
      p += Math.max(0, gp - (gradePoints(past.grade) ?? 0)) * crd;
      return say(
        `${code} (retake): ${past.grade} to ${grade}`,
        `${code} (রিটেক): ${past.grade} থেকে ${grade}`,
      );
    });
    const next = p / cr;
    return `${lines.join("\n")}\n${say("CGPA", "CGPA")} ${f(now)} → ${f(next)} (${signed(next - now)})`;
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
      "You can retake a course when your grade is B or lower. Only the best grade counts. F counts in CGPA until you replace it with a better grade, and earns no credit. I and W are not counted in GPA.",
      "গ্রেড B বা তার নিচে হলে কোর্সটা রিটেক করা যায়। শুধু সেরা গ্রেডটা গোনা হয়। F ভালো গ্রেড দিয়ে বদলানো পর্যন্ত CGPA-তে গোনা হয়, কিন্তু ক্রেডিট দেয় না। I আর W GPA-তে গোনা হয় না।",
    );
  if (ask.intent === "overview") return `${summary} ${say("Target", "টার্গেট")}: ${f(data.target)}`;
  return say(
    "I can answer about your CGPA, retakes, course comparisons, target, waiver, courses and rules.",
    "আমি CGPA, রিটেক, কোর্স তুলনা, টার্গেট, ওয়েভার, কোর্স আর নিয়ম নিয়ে উত্তর দিতে পারি।",
  );
}

export const GEMINI_DEFAULT_MODEL = "gemini-3.5-flash-lite";

export const COACH_READER_PROMPT = `Read a student's question about CGPA and retakes. It may be English, Bangla, or Banglish (Bangla in Latin letters), often from speech recognition. Reply with JSON only:
{"intent": one of "compare" (which of some courses helps CGPA more), "whatif" (what the CGPA becomes with given grades in one or more courses), "best_retake", "waiver", "target" (what is needed to reach a CGPA), "history" (past grades), "enrolled" (this semester's courses), "rules" (grading or retake policy), "saved", "overview" (current CGPA or credits), "unknown",
"bangla": true if the student wrote Bangla or Banglish,
"courses": [{"code": "ENG103", "currentGrade": a grade already received or null, "expectedGrade": a grade the student hopes for or null}],
"target": a CGPA the student wants, or null}
Spoken codes count: "ইংলিশ ওয়ান ও থ্রি" is ENG103, "সিএসই ৪৪৫" is CSE445. Grades are A, A-, B+, B, B-, C+, C, C-, D+, D, F ("বি প্লাস" is B+).`;

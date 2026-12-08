import { useState, useEffect, useMemo, useRef, type ChangeEvent, type FormEvent } from "react";
import { toast } from "@/lib/toast";
import {
  CGPA_TARGET_DEFAULT,
  CGPA_TARGET_MAX,
  CGPA_TARGET_MIN,
} from "../../../../shared/schemas/cgpa";
interface Attempt {
  id: string;
  course_code: string;
  course_title: string;
  term: string;
  grade: string;
  grade_point: number;
  credits: number;
  faculty: string;
  retake_status: string;
}

interface CurrentCourse {
  id: string;
  code: string;
  title: string;
  credits: number;
  section: number;
  faculty: string;
  schedule: string;
  room: string;
  term?: string;
}

interface ProfileState {
  prior_credits: number;
  prior_cgpa: number;
  department?: string;
}

interface RetakeComparison {
  id: string;
  retake_course_code: string;
  retake_credits: number;
  retake_current_grade: string;
  retake_current_gp: number;
  retake_target_grade: string;
  retake_target_gp: number;
  new_course_code: string;
  new_credits: number;
  new_expected_grade: string;
  new_expected_gp: number;
  retake_gain: number;
  new_course_gain: number;
  winner: "Retake" | "New Course" | "Tie";
}

type SubTab = "overview" | "retake_lab";

const STANDARD_CALENDAR_TERMS = [
  "Spring 2023",
  "Summer 2023",
  "Fall 2023",
  "Spring 2024",
  "Summer 2024",
  "Fall 2024",
  "Spring 2025",
  "Summer 2025",
  "Fall 2025",
  "Spring 2026",
  "Summer 2026",
  "Fall 2026",
];

const TARGET_PRESETS = [3.0, 3.3, 3.5, 3.75, 4.0];
// ceiling: a slider drag fires many changes; one save after the thumb rests keeps it to a single write. Revisit if saves feel late.
const TARGET_SAVE_DEBOUNCE_MS = 400;

// NSU Policy (FR-GPA-2): Retake allowed only below B+ (3.30)
const RETAKE_ELIGIBLE_GRADES = ["B", "B-", "C+", "C", "C-", "D+", "D", "F"];

const gradePoints: Record<string, number> = {
  A: 4.0,
  "A-": 3.7,
  "B+": 3.3,
  B: 3.0,
  "B-": 2.7,
  "C+": 2.3,
  C: 2.0,
  "C-": 1.7,
  "D+": 1.3,
  D: 1.0,
  F: 0.0,
};

const formatTerm = (raw: string): string => {
  if (!raw) return "";
  const cleaned = raw.trim();
  const match = cleaned.match(/^([a-zA-Z]+)\s*(\d{4})$/);
  if (match) {
    const season = match[1].charAt(0).toUpperCase() + match[1].slice(1).toLowerCase();
    const year = match[2];
    return `${season} ${year}`;
  }
  return cleaned;
};

export default function CgpaPage() {
  const [activeTab, setActiveTab] = useState<SubTab>("overview");

  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [currentCourses, setCurrentCourses] = useState<CurrentCourse[]>([]);
  const [targetCgpa, setTargetCgpa] = useState<number>(CGPA_TARGET_DEFAULT);
  /** The last target the server is known to hold, so a commit that changes nothing skips the write. */
  const savedTarget = useRef<number>(CGPA_TARGET_DEFAULT);
  const [targetInputVal, setTargetInputVal] = useState<string>(CGPA_TARGET_DEFAULT.toFixed(2));
  const [activeTerm, setActiveTerm] = useState<string>("Fall 2026");
  const [profile, setProfile] = useState<ProfileState>({ prior_credits: 0, prior_cgpa: 0 });
  const [userCreatedTerms, setUserCreatedTerms] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  // Retake ROI Lab — Real DB records only (Zero dummy data)
  const [retakeComparisons, setRetakeComparisons] = useState<RetakeComparison[]>([]);

  // Retake vs. New Course Comparator inputs (All start empty)
  const [cmpRetakeCode, setCmpRetakeCode] = useState<string>("");
  const [cmpRetakeCredits, setCmpRetakeCredits] = useState<string>("");
  const [cmpRetakeCurrentGrade, setCmpRetakeCurrentGrade] = useState<string>("");
  const [cmpRetakeTargetGrade, setCmpRetakeTargetGrade] = useState<string>("");
  const [cmpNewCode, setCmpNewCode] = useState<string>("");
  const [cmpNewCredits, setCmpNewCredits] = useState<string>("");
  const [cmpNewGrade, setCmpNewGrade] = useState<string>("");
  const [cmpError, setCmpError] = useState<string>("");
  const [cmpSuccess, setCmpSuccess] = useState<string>("");

  // Modals & UI states
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isEnrollModalOpen, setIsEnrollModalOpen] = useState(false);
  const [isCustomTermModalOpen, setIsCustomTermModalOpen] = useState(false);
  const [isBaselineModalOpen, setIsBaselineModalOpen] = useState(false);
  const [customTermInput, setCustomTermInput] = useState("");
  const [searchFilter, setSearchFilter] = useState("");

  // Baseline Form state
  const [baseCreditsInput, setBaseCreditsInput] = useState<string>("");
  const [baseCgpaInput, setBaseCgpaInput] = useState<string>("");

  // Attempt Form State
  const [courseCode, setCourseCode] = useState("");
  const [courseTitle, setCourseTitle] = useState("");
  const [term, setTerm] = useState("Fall 2026");
  const [grade, setGrade] = useState("A");
  const [credits, setCredits] = useState(3);
  const [faculty, setFaculty] = useState("");

  // Enroll Form State
  const [enCode, setEnCode] = useState("");
  const [enTitle, setEnTitle] = useState("");
  const [enCredits, setEnCredits] = useState(3);
  const [enSection, setEnSection] = useState(1);
  const [enFaculty, setEnFaculty] = useState("");
  const [enSchedule, setEnSchedule] = useState("ST 09:40 AM - 11:10 AM");
  const [enRoom, setEnRoom] = useState("SAC 402");

  const fetchDashboardData = async () => {
    try {
      setLoading(true);
      const res = await fetch("/api/cgpa/dashboard-data");
      if (res.ok) {
        const data = await res.json();
        setAttempts(data.attempts || []);
        setCurrentCourses(data.enrolledCourses || []);
        setRetakeComparisons(data.retakeComparisons || []);
        if (data.targetCgpa) {
          const t = Number(data.targetCgpa);
          setTargetCgpa(t);
          setTargetInputVal(t.toFixed(2));
          savedTarget.current = t;
        }
        if (data.profile) {
          const priorC = data.profile.prior_credits || 0;
          const priorG = data.profile.prior_cgpa || 0.0;
          setProfile({
            prior_credits: priorC,
            prior_cgpa: priorG,
            department: data.profile.department || "CSE",
          });
          setBaseCreditsInput(priorC > 0 ? String(priorC) : "");
          setBaseCgpaInput(priorG > 0 ? String(priorG) : "");
        }
      }
    } catch (err) {
      console.error("Failed to load DB data:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // Deferred to clear react(set-state-in-effect): fetchDashboardData calls setLoading synchronously.
    void Promise.resolve().then(fetchDashboardData);
  }, []);

  const allTerms = useMemo(() => {
    const termsMap = new Map<string, string>();

    STANDARD_CALENDAR_TERMS.forEach((t) => {
      const formatted = formatTerm(t);
      termsMap.set(formatted.toLowerCase(), formatted);
    });

    attempts.forEach((a) => {
      if (a.term) {
        const formatted = formatTerm(a.term);
        termsMap.set(formatted.toLowerCase(), formatted);
      }
    });

    currentCourses.forEach((c) => {
      if (c.term) {
        const formatted = formatTerm(c.term);
        termsMap.set(formatted.toLowerCase(), formatted);
      }
    });

    userCreatedTerms.forEach((t) => {
      const formatted = formatTerm(t);
      termsMap.set(formatted.toLowerCase(), formatted);
    });

    if (activeTerm) {
      const formatted = formatTerm(activeTerm);
      termsMap.set(formatted.toLowerCase(), formatted);
    }

    const seasonRank: Record<string, number> = { spring: 1, summer: 2, fall: 3 };

    return Array.from(termsMap.values()).sort((a, b) => {
      const [seasonA, yearA] = a.split(" ");
      const [seasonB, yearB] = b.split(" ");
      if (yearA !== yearB) {
        return (parseInt(yearA) || 0) - (parseInt(yearB) || 0);
      }
      return (seasonRank[seasonA?.toLowerCase()] || 0) - (seasonRank[seasonB?.toLowerCase()] || 0);
    });
  }, [attempts, currentCourses, userCreatedTerms, activeTerm]);

  const handleCreateCustomTerm = (e: FormEvent) => {
    e.preventDefault();
    if (!customTermInput.trim()) return;

    const formatted = formatTerm(customTermInput.trim());
    setUserCreatedTerms((prev) => [...prev, formatted]);
    setActiveTerm(formatted);
    setTerm(formatted);
    setCustomTermInput("");
    setIsCustomTermModalOpen(false);
  };

  const handleSaveBaseline = async (e: FormEvent) => {
    e.preventDefault();
    const cleanCredits = parseInt(baseCreditsInput.trim(), 10) || 0;
    const cleanCgpa = parseFloat(baseCgpaInput.trim()) || 0.0;

    try {
      const res = await fetch("/api/cgpa/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          priorCredits: cleanCredits,
          priorCgpa: cleanCgpa,
        }),
      });

      if (res.ok) {
        setIsBaselineModalOpen(false);
        await fetchDashboardData();
        toast("Baseline saved.");
      } else {
        toast.error("Failed to save baseline into database.");
      }
    } catch (err) {
      console.error("Error saving baseline:", err);
      toast.error("Failed to save baseline into database.");
    }
  };

  const activeTermCourses = useMemo(() => {
    const currentActiveFormatted = formatTerm(activeTerm).toLowerCase();
    return currentCourses.filter((c) => {
      if (!c.term) return true;
      return formatTerm(c.term).toLowerCase() === currentActiveFormatted;
    });
  }, [currentCourses, activeTerm]);

  // Unified CGPA calculation
  const { currentCgpa, totalCredits, semesterProgression, recommendedRetakes, potentialBoost } =
    useMemo(() => {
      let earnedPoints = (profile.prior_credits || 0) * (profile.prior_cgpa || 0);
      let earnedCredits = profile.prior_credits || 0;
      const termMap: Record<string, { totalPoints: number; totalCredits: number }> = {};
      const retakesList: Attempt[] = [];

      attempts.forEach((a) => {
        earnedPoints += a.grade_point * a.credits;
        earnedCredits += a.credits;
        if (a.grade_point < 3.0) {
          retakesList.push(a);
        }

        const formattedTermName = formatTerm(a.term);
        if (!termMap[formattedTermName]) {
          termMap[formattedTermName] = { totalPoints: 0, totalCredits: 0 };
        }
        termMap[formattedTermName].totalPoints += a.grade_point * a.credits;
        termMap[formattedTermName].totalCredits += a.credits;
      });

      const cgpa = earnedCredits > 0 ? (earnedPoints / earnedCredits).toFixed(2) : "0.00";

      const terms = Object.keys(termMap);
      const progression = terms.map((t, idx) => ({
        sem: t,
        gpa: Number((termMap[t].totalPoints / termMap[t].totalCredits).toFixed(2)),
        x: 30 + idx * (460 / Math.max(terms.length - 1, 1)),
        y:
          120 -
          Math.min(
            Math.max((termMap[t].totalPoints / termMap[t].totalCredits / 4.0) * 100, 20),
            100,
          ),
      }));

      let hypotheticalPoints = earnedPoints;
      retakesList.forEach((r) => {
        hypotheticalPoints += (4.0 - r.grade_point) * r.credits;
      });
      const boostedCgpa = earnedCredits > 0 ? hypotheticalPoints / earnedCredits : 0;
      const boostDiff = (boostedCgpa - Number(cgpa)).toFixed(2);

      return {
        currentCgpa: Number(cgpa),
        totalCredits: earnedCredits,
        semesterProgression: progression,
        recommendedRetakes: retakesList,
        potentialBoost: Number(boostDiff) > 0 ? `+${boostDiff}` : "+0.00",
      };
    }, [attempts, profile]);

  const enrolledCreditsCount = useMemo(() => {
    return activeTermCourses.reduce((sum, c) => sum + c.credits, 0);
  }, [activeTermCourses]);

  // Target required GPA calculation
  const { requiredGpaNum, requiredGpaSubtext, isAchievable } = useMemo(() => {
    const nextCredits = enrolledCreditsCount > 0 ? enrolledCreditsCount : 9;
    const neededPoints = targetCgpa * (totalCredits + nextCredits) - currentCgpa * totalCredits;
    const req = neededPoints / nextCredits;

    if (totalCredits === 0 && enrolledCreditsCount === 0) {
      return {
        requiredGpaNum: 0,
        requiredGpaSubtext: "Use Fast Baseline Setup or Enrol Course to start planning.",
        isAchievable: true,
      };
    }

    if (req > 4.0) {
      return {
        requiredGpaNum: req,
        requiredGpaSubtext: `Impossible in this term (Needs ${req.toFixed(2)} > 4.00)`,
        isAchievable: false,
      };
    }

    if (req <= 0) {
      return {
        requiredGpaNum: 0,
        requiredGpaSubtext: "Target already achieved! Passing grades are sufficient.",
        isAchievable: true,
      };
    }

    return {
      requiredGpaNum: req,
      requiredGpaSubtext: `Or if achievable: ${req.toFixed(2)} GPA needed across ${nextCredits} credits`,
      isAchievable: true,
    };
  }, [targetCgpa, currentCgpa, totalCredits, enrolledCreditsCount]);

  // Minimum grade planner
  const { courseGradePlan, maxPossibleCgpa } = useMemo(() => {
    if (activeTermCourses.length === 0)
      return { courseGradePlan: [], maxPossibleCgpa: currentCgpa };

    const totalTermCredits = activeTermCourses.reduce((sum, c) => sum + c.credits, 0);
    const maxPoints = currentCgpa * totalCredits + 4.0 * totalTermCredits;
    const maxCgpa = (maxPoints / (totalCredits + totalTermCredits)).toFixed(2);

    const plan = activeTermCourses.map((course) => {
      if (!isAchievable) {
        return {
          code: course.code,
          title: course.title,
          credits: course.credits,
          minGrade: "Target: A (Aim for max)",
          badgeColor: "text-amber-700 bg-amber-50/80 border-amber-200/80 shadow-xs",
        };
      }

      let recommendedLetter = "A";
      if (requiredGpaNum <= 2.0) recommendedLetter = "C";
      else if (requiredGpaNum <= 2.3) recommendedLetter = "C+";
      else if (requiredGpaNum <= 2.7) recommendedLetter = "B-";
      else if (requiredGpaNum <= 3.0) recommendedLetter = "B";
      else if (requiredGpaNum <= 3.3) recommendedLetter = "B+";
      else if (requiredGpaNum <= 3.7) recommendedLetter = "A-";
      else recommendedLetter = "A";

      return {
        code: course.code,
        title: course.title,
        credits: course.credits,
        minGrade: `Target: ${recommendedLetter}`,
        badgeColor: "text-teal-700 bg-teal-50/80 border-teal-200/80 shadow-xs",
      };
    });

    return { courseGradePlan: plan, maxPossibleCgpa: Number(maxCgpa) };
  }, [activeTermCourses, requiredGpaNum, isAchievable, currentCgpa, totalCredits]);

  const gaugePercent = Math.min(
    Math.max(((targetCgpa - CGPA_TARGET_MIN) / (CGPA_TARGET_MAX - CGPA_TARGET_MIN)) * 100, 5),
    100,
  );

  const targetSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const targetSaveSeq = useRef(0);
  const targetSaveAbort = useRef<AbortController | null>(null);

  // A pending slider save must not fire after the page is gone.
  useEffect(
    () => () => {
      if (targetSaveTimer.current) clearTimeout(targetSaveTimer.current);
    },
    [],
  );

  /** Only the latest save's outcome is acted on: an older request is aborted and its result ignored. */
  const saveTarget = async (value: number) => {
    const seq = ++targetSaveSeq.current;
    targetSaveAbort.current?.abort();
    const controller = new AbortController();
    targetSaveAbort.current = controller;
    try {
      const res = await fetch("/api/cgpa/target", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetCgpa: value }),
        signal: controller.signal,
      });
      if (seq !== targetSaveSeq.current) return;
      if (res.ok) savedTarget.current = value;
      else toast.error("Failed to update target CGPA.");
    } catch {
      if (seq === targetSaveSeq.current) toast.error("Failed to update target CGPA.");
    }
  };

  /** Commits a value (blur, Enter, preset) now, replacing any pending slider save. Skips a no-op write. */
  const handleUpdateTarget = async (val: number) => {
    const clamped =
      Math.round(Math.min(Math.max(val, CGPA_TARGET_MIN), CGPA_TARGET_MAX) * 100) / 100;
    if (targetSaveTimer.current) clearTimeout(targetSaveTimer.current);
    setTargetCgpa(clamped);
    setTargetInputVal(clamped.toFixed(2));
    if (clamped === savedTarget.current) return;
    await saveTarget(clamped);
  };

  /** The slider moves continuously, so it saves once after it rests. */
  const handleSliderTargetChange = (val: number) => {
    setTargetCgpa(val);
    setTargetInputVal(val.toFixed(2));
    if (targetSaveTimer.current) clearTimeout(targetSaveTimer.current);
    targetSaveTimer.current = setTimeout(() => void saveTarget(val), TARGET_SAVE_DEBOUNCE_MS);
  };

  // Typing only updates the box and the live figures; the save waits for blur or Enter.
  const handleManualTargetChange = (e: ChangeEvent<HTMLInputElement>) => {
    const text = e.target.value;
    if (text === "" || /^\d*\.?\d*$/.test(text)) {
      setTargetInputVal(text);
      const parsed = parseFloat(text);
      if (!isNaN(parsed) && parsed >= CGPA_TARGET_MIN && parsed <= CGPA_TARGET_MAX) {
        setTargetCgpa(parsed);
      }
    }
  };

  const handleManualTargetBlur = () => {
    let parsed = parseFloat(targetInputVal);
    if (isNaN(parsed) || parsed < CGPA_TARGET_MIN) parsed = CGPA_TARGET_MIN;
    if (parsed > CGPA_TARGET_MAX) parsed = CGPA_TARGET_MAX;
    void handleUpdateTarget(parsed);
  };

  const handleAddAttempt = async (e: FormEvent) => {
    e.preventDefault();
    if (!courseCode.trim()) return;

    const gp = gradePoints[grade] ?? 0;
    const retakeStatus =
      gp < 2.0 ? "High-impact" : gp <= 2.5 ? "Moderate" : gp < 3.3 ? "Eligible" : "Not recommended";

    const payload = {
      courseCode: courseCode.toUpperCase(),
      courseTitle: courseTitle || courseCode.toUpperCase(),
      term: formatTerm(term),
      grade,
      gradePoint: gp,
      credits: Number(credits),
      faculty: faculty.toUpperCase() || "TBA",
      retakeStatus,
    };

    const res = await fetch("/api/cgpa/attempt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (res.ok) {
      void fetchDashboardData();
      setCourseCode("");
      setCourseTitle("");
      setFaculty("");
      setIsModalOpen(false);
    }
  };

  const handleDeleteAttempt = async (id: string) => {
    const res = await fetch(`/api/cgpa/attempt/${id}`, { method: "DELETE" });
    if (res.ok) void fetchDashboardData();
  };

  const handleEnrollCourse = async (e: FormEvent) => {
    e.preventDefault();
    if (!enCode.trim()) return;

    const payload = {
      code: enCode.toUpperCase(),
      title: enTitle || enCode.toUpperCase(),
      credits: Number(enCredits),
      section: Number(enSection),
      faculty: enFaculty.toUpperCase() || "TBA",
      schedule: enSchedule,
      room: enRoom || "TBA",
      term: formatTerm(activeTerm),
    };

    const res = await fetch("/api/cgpa/enroll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (res.ok) {
      void fetchDashboardData();
      setEnCode("");
      setEnTitle("");
      setEnFaculty("");
      setIsEnrollModalOpen(false);
    }
  };

  const handleDropCourse = async (id: string) => {
    const res = await fetch(`/api/cgpa/enroll/${id}`, { method: "DELETE" });
    if (res.ok) void fetchDashboardData();
  };

  // Real low-grade attempts from DB (< B+) for optional 1-click fill into Option A (Zero dummy data)
  const eligibleAttemptsFromDb = useMemo(() => {
    const bestMap = new Map<string, Attempt>();
    attempts.forEach((a) => {
      const code = a.course_code.trim().toUpperCase();
      const existing = bestMap.get(code);
      if (!existing || a.grade_point > existing.grade_point) {
        bestMap.set(code, a);
      }
    });
    return Array.from(bestMap.values()).filter((a) => a.grade_point < 3.3);
  }, [attempts]);

  // Live Preview for Retake vs. New Course Comparator
  const liveComparison = useMemo(() => {
    const rCr = parseInt(cmpRetakeCredits, 10);
    const nCr = parseInt(cmpNewCredits, 10);
    const rCurGp = cmpRetakeCurrentGrade ? gradePoints[cmpRetakeCurrentGrade] : undefined;
    const rTgtGp = cmpRetakeTargetGrade ? gradePoints[cmpRetakeTargetGrade] : undefined;
    const nGp = cmpNewGrade ? gradePoints[cmpNewGrade] : undefined;

    const isReady =
      totalCredits > 0 &&
      !isNaN(rCr) &&
      rCr > 0 &&
      !isNaN(nCr) &&
      nCr > 0 &&
      rCurGp !== undefined &&
      rTgtGp !== undefined &&
      rTgtGp > rCurGp &&
      nGp !== undefined;

    if (!isReady) {
      return {
        isReady: false,
        retakeProjected: currentCgpa,
        retakeGain: 0,
        newCourseProjected: currentCgpa,
        newCourseGain: 0,
        winner: "Tie" as "Retake" | "New Course" | "Tie",
        diff: 0,
        multiplier: null as string | null,
      };
    }

    const basePoints = currentCgpa * totalCredits;

    // Option A: Retake (NSU best-grade replacement, credits counted once)
    const retakeProjected = Math.min(4.0, (basePoints + (rTgtGp - rCurGp) * rCr) / totalCredits);
    const retakeGain = retakeProjected - currentCgpa;

    // Option B: New Course (Adds new credits to denominator)
    const newCourseProjected = (basePoints + nGp * nCr) / (totalCredits + nCr);
    const newCourseGain = newCourseProjected - currentCgpa;

    let winner: "Retake" | "New Course" | "Tie" = "Tie";
    if (retakeGain > newCourseGain + 0.00001) winner = "Retake";
    else if (newCourseGain > retakeGain + 0.00001) winner = "New Course";

    const diff = Math.abs(retakeGain - newCourseGain);
    const multiplier =
      newCourseGain > 0.0001 && retakeGain > 0 ? (retakeGain / newCourseGain).toFixed(1) : null;

    return {
      isReady: true,
      retakeProjected,
      retakeGain,
      newCourseProjected,
      newCourseGain,
      winner,
      diff,
      multiplier,
    };
  }, [
    totalCredits,
    currentCgpa,
    cmpRetakeCredits,
    cmpRetakeCurrentGrade,
    cmpRetakeTargetGrade,
    cmpNewCredits,
    cmpNewGrade,
  ]);

  // Top Summary Card Stats based on real saved comparisons in D1 SQLite
  const comparisonSummary = useMemo(() => {
    const retakeWins = retakeComparisons.filter((c) => c.winner === "Retake").length;
    const newCourseWins = retakeComparisons.filter((c) => c.winner === "New Course").length;
    const bestGain = retakeComparisons.reduce((max, c) => {
      const top = Math.max(Number(c.retake_gain) || 0, Number(c.new_course_gain) || 0);
      return top > max ? top : max;
    }, 0);
    const bestProjected = totalCredits > 0 ? Math.min(4.0, currentCgpa + bestGain) : 0;
    const unlocksWaiver = currentCgpa < 3.5 && bestProjected >= 3.5;

    return {
      totalSaved: retakeComparisons.length,
      retakeWins,
      newCourseWins,
      bestGain,
      bestProjected,
      unlocksWaiver,
    };
  }, [retakeComparisons, currentCgpa, totalCredits]);

  const handleQuickFillCmpAttempt = (attempt: Attempt) => {
    setCmpRetakeCode(attempt.course_code.toUpperCase());
    setCmpRetakeCredits(String(attempt.credits));
    if (RETAKE_ELIGIBLE_GRADES.includes(attempt.grade)) {
      setCmpRetakeCurrentGrade(attempt.grade);
    }
    setCmpRetakeTargetGrade("");
    setCmpError("");
  };

  const handleSaveComparison = async (e: FormEvent) => {
    e.preventDefault();
    setCmpError("");
    setCmpSuccess("");

    if (!liveComparison.isReady || !cmpRetakeCode.trim() || !cmpNewCode.trim()) {
      setCmpError(
        totalCredits === 0
          ? "Please set Fast Baseline Setup or add past attempts first."
          : "Please complete all fields for both Option A and Option B.",
      );
      return;
    }

    const payload = {
      retakeCourseCode: cmpRetakeCode.trim().toUpperCase(),
      retakeCredits: parseInt(cmpRetakeCredits, 10),
      retakeCurrentGrade: cmpRetakeCurrentGrade,
      retakeCurrentGp: gradePoints[cmpRetakeCurrentGrade],
      retakeTargetGrade: cmpRetakeTargetGrade,
      retakeTargetGp: gradePoints[cmpRetakeTargetGrade],
      newCourseCode: cmpNewCode.trim().toUpperCase(),
      newCredits: parseInt(cmpNewCredits, 10),
      newExpectedGrade: cmpNewGrade,
      newExpectedGp: gradePoints[cmpNewGrade],
      retakeGain: liveComparison.retakeGain,
      newCourseGain: liveComparison.newCourseGain,
      winner: liveComparison.winner,
    };

    try {
      const res = await fetch("/api/cgpa/retake-comparison", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await res.json();

      if (res.ok && result.success) {
        await fetchDashboardData();
        setCmpSuccess(
          `${payload.retakeCourseCode} vs ${payload.newCourseCode} saved into retake_comparisons table.`,
        );
        setCmpRetakeCode("");
        setCmpRetakeCredits("");
        setCmpRetakeCurrentGrade("");
        setCmpRetakeTargetGrade("");
        setCmpNewCode("");
        setCmpNewCredits("");
        setCmpNewGrade("");
        setTimeout(() => setCmpSuccess(""), 3500);
      } else {
        setCmpError(result.error || "Failed to save comparison.");
      }
    } catch (err) {
      console.error("Save comparison error:", err);
      setCmpError("Network error while connecting to backend.");
    }
  };

  const handleDeleteComparison = async (id: string) => {
    const res = await fetch(`/api/cgpa/retake-comparison/${id}`, { method: "DELETE" });
    if (res.ok) void fetchDashboardData();
  };

  const filteredAttempts = attempts.filter((a) => {
    return (
      a.course_code.toLowerCase().includes(searchFilter.toLowerCase()) ||
      a.course_title.toLowerCase().includes(searchFilter.toLowerCase())
    );
  });

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center text-slate-500 text-sm font-medium">
        <span className="w-5 h-5 rounded-full border-2 border-teal-600 border-t-transparent animate-spin mr-3"></span>
        Connecting to academic profile...
      </div>
    );
  }

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-7xl mx-auto text-slate-800 bg-[#F8FAFC] min-h-screen font-sans">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200/80">
        <div>
          <span className="text-[11px] uppercase tracking-widest text-teal-600 font-extrabold">
            COMPANION
          </span>
          <h1 className="text-2xl md:text-3xl font-black text-slate-900 tracking-tight mt-0.5">
            CGPA & retakes
          </h1>
        </div>

        {/* Actions Bar */}
        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            onClick={() => setIsBaselineModalOpen(true)}
            className="bg-white hover:bg-teal-50/50 text-slate-700 hover:text-teal-700 border border-slate-200/90 text-xs font-bold px-3.5 py-2 rounded-xl transition flex items-center gap-2 shadow-[0_2px_8px_rgba(0,0,0,0.03)]"
          >
            <span className="text-teal-600 font-black">⚡</span> Fast Baseline Setup
          </button>

          <div className="relative flex items-center bg-white border border-slate-200/90 rounded-xl px-3 py-2 shadow-[0_2px_8px_rgba(0,0,0,0.03)] focus-within:border-teal-500">
            <select
              value={formatTerm(activeTerm)}
              onChange={(e) => {
                if (e.target.value === "__custom__") {
                  setIsCustomTermModalOpen(true);
                } else {
                  setActiveTerm(e.target.value);
                  setTerm(e.target.value);
                }
              }}
              className="bg-transparent text-xs font-semibold text-slate-700 focus:outline-none cursor-pointer pr-1"
            >
              {allTerms.map((t) => (
                <option key={t} value={t} className="bg-white text-slate-800">
                  {t}
                </option>
              ))}
              <option disabled className="bg-slate-50 text-slate-400">
                ──────────
              </option>
              <option value="__custom__" className="bg-white text-teal-600 font-bold">
                + Add New / Custom Semester...
              </option>
            </select>
          </div>

          <button
            onClick={() => setIsEnrollModalOpen(true)}
            className="bg-slate-900 hover:bg-slate-800 text-xs font-bold text-white px-4 py-2 rounded-xl transition flex items-center gap-1.5 shadow-sm"
          >
            <span>+</span> Enrol Course
          </button>
        </div>
      </div>

      {/* Sub-Navigation Pill Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 border-b border-slate-200/70 scrollbar-none">
        <button
          onClick={() => setActiveTab("overview")}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 whitespace-nowrap ${
            activeTab === "overview"
              ? "bg-white text-teal-800 border border-teal-200/80 shadow-[0_2px_8px_rgba(13,148,136,0.08)] ring-1 ring-teal-500/10"
              : "text-slate-500 hover:text-slate-800 hover:bg-white/80"
          }`}
        >
          <span>📊</span> Overview
        </button>

        <button
          onClick={() => setActiveTab("retake_lab")}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 whitespace-nowrap ${
            activeTab === "retake_lab"
              ? "bg-white text-teal-800 border border-teal-200/80 shadow-[0_2px_8px_rgba(13,148,136,0.08)] ring-1 ring-teal-500/10"
              : "text-slate-500 hover:text-slate-800 hover:bg-white/80"
          }`}
        >
          <span>🔥</span> Retake ROI Lab
        </button>
      </div>

      {/* TAB 1: OVERVIEW & DASHBOARD */}
      {activeTab === "overview" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left Column (2 Cols) */}
          <div className="lg:col-span-2 space-y-6">
            {/* Academic Standing Card */}
            <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-[0_4px_20px_rgba(0,0,0,0.03)] relative overflow-hidden">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 items-center">
                <div>
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                    CURRENT CUMULATIVE
                  </span>
                  <div className="flex items-baseline gap-2 mt-1">
                    <span className="text-5xl md:text-6xl font-black text-slate-900 tracking-tight">
                      {currentCgpa.toFixed(2)}
                    </span>
                    <span className="text-xs text-slate-400 font-bold">/ 4.00</span>
                  </div>
                </div>

                <div className="space-y-1.5 border-l border-slate-100 sm:pl-6">
                  <div>
                    <span className="text-xs font-bold text-slate-800 block">
                      Curriculum credits: {totalCredits} completed
                    </span>
                    <span className="text-[11px] text-slate-400 font-medium block">
                      ({profile.prior_credits || 0} baseline +{" "}
                      {totalCredits - (profile.prior_credits || 0)} courses)
                    </span>
                  </div>
                  <div className="pt-1">
                    <span className="text-[11px] text-slate-400 block font-medium">
                      Enrolled Term Load:
                    </span>
                    <span className="text-xs text-slate-700 font-semibold">
                      {enrolledCreditsCount} Credits ({formatTerm(activeTerm)})
                    </span>
                  </div>
                </div>

                <div className="space-y-1 sm:text-right border-l sm:border-l-0 border-slate-100 sm:pl-0">
                  <span className="text-[11px] text-slate-400 block font-semibold uppercase">
                    Degree Progress:
                  </span>
                  <span className="text-sm font-extrabold text-slate-800">
                    {totalCredits} <span className="text-slate-400 font-normal">/ 130 credits</span>
                  </span>
                  <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden mt-2">
                    <div
                      className="bg-teal-600 h-full rounded-full transition-all duration-500"
                      style={{ width: `${Math.min((totalCredits / 130) * 100, 100)}%` }}
                    ></div>
                  </div>
                </div>
              </div>

              {/* Tuition Waiver Banner */}
              <div
                className={`mt-5 rounded-2xl p-3.5 flex items-center justify-between border ${
                  currentCgpa >= 3.5
                    ? "bg-emerald-50/70 border-emerald-200/80 text-emerald-900"
                    : "bg-slate-50 border-slate-200/80 text-slate-600"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <span className="text-emerald-700 text-sm font-black">ⓘ</span>
                  <span className="text-xs font-semibold">
                    Waiver threshold: Maintain ≥ 3.50 CGPA
                  </span>
                </div>
                <span
                  className={`text-[10px] font-black px-3 py-1 rounded-lg border uppercase tracking-wider ${
                    currentCgpa >= 3.5
                      ? "bg-emerald-600 text-white border-emerald-600 shadow-xs"
                      : "bg-slate-200 text-slate-600 border-slate-300"
                  }`}
                >
                  {currentCgpa >= 3.5 ? "ELIGIBLE" : "NOT ELIGIBLE"}
                </span>
              </div>
            </div>

            {/* Current Semester Enrolled Courses */}
            <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-[0_4px_20px_rgba(0,0,0,0.03)]">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
                <div>
                  <h3 className="text-sm font-black text-slate-900">
                    Current Semester Enrolled Courses{" "}
                    <span className="text-slate-400 font-medium">
                      ({formatTerm(activeTerm)} • {enrolledCreditsCount} Credits Enrolled)
                    </span>
                  </h3>
                </div>
                <button
                  onClick={() => setIsEnrollModalOpen(true)}
                  className="bg-teal-50 hover:bg-teal-100/80 text-teal-800 text-xs font-bold px-3 py-1.5 rounded-xl border border-teal-200/80 transition flex items-center gap-1.5 shadow-2xs"
                >
                  <span>+</span> Add enrolled course
                </button>
              </div>

              {activeTermCourses.length === 0 ? (
                <div className="py-10 text-center text-slate-400 text-xs">
                  No enrolled courses for{" "}
                  <strong className="text-slate-600">{formatTerm(activeTerm)}</strong>. Click{" "}
                  <strong
                    className="text-teal-600 cursor-pointer"
                    onClick={() => setIsEnrollModalOpen(true)}
                  >
                    + Add enrolled course
                  </strong>{" "}
                  to register your active courses.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
                  {activeTermCourses.map((c) => (
                    <div
                      key={c.id}
                      className="bg-[#FAFBFD] border border-slate-200/80 p-4 rounded-2xl flex flex-col justify-between hover:border-teal-300 transition-all shadow-2xs"
                    >
                      <div>
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-black text-slate-900">
                            {c.code} Sec {c.section}
                          </span>
                        </div>
                        <h4 className="text-xs font-semibold text-slate-700 mt-1 line-clamp-1">
                          {c.title}
                        </h4>
                        <div className="mt-3 space-y-1 text-[11px] text-slate-500">
                          <div>
                            Faculty: <strong className="text-slate-800">{c.faculty}</strong> &nbsp;{" "}
                            {c.credits} Credits
                          </div>
                          <div className="font-mono text-[10px] text-slate-600">
                            ⏰ {c.schedule}
                          </div>
                          <div className="text-[10px]">📍 Room: {c.room}</div>
                        </div>
                      </div>

                      <div className="mt-3 pt-2 border-t border-slate-200/60 flex justify-end">
                        <button
                          onClick={() => handleDropCourse(c.id)}
                          className="text-[10px] text-slate-400 hover:text-rose-600 font-bold transition"
                        >
                          Drop course
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Dynamic CGPA progression chart */}
            <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-[0_4px_20px_rgba(0,0,0,0.03)]">
              <h3 className="text-sm font-black text-slate-900 mb-2">CGPA progression</h3>

              {semesterProgression.length === 0 ? (
                <div className="py-8 text-slate-500 text-xs">
                  <p>
                    Add completed term attempts below to generate your semester progression curve.
                  </p>
                  <p className="text-slate-400 text-[11px] mt-1">
                    Or chart showing past semester's data. Since baseline was used, we keep a nice
                    clean curve or single starting point.
                  </p>
                  {profile.prior_credits > 0 && (
                    <div className="mt-4 flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-teal-600"></span>
                      <span className="text-xs text-teal-800 font-bold">
                        Baseline: {profile.prior_cgpa} CGPA ({profile.prior_credits} credits
                        completed)
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="w-full mt-2 bg-[#FAFBFD] rounded-2xl p-4 border border-slate-200/70 overflow-x-auto">
                  <svg viewBox="0 0 540 140" className="w-full h-36">
                    <line x1="20" y1="30" x2="520" y2="30" stroke="#E2E8F0" strokeDasharray="4" />
                    <line x1="20" y1="70" x2="520" y2="70" stroke="#E2E8F0" strokeDasharray="4" />
                    <line x1="20" y1="110" x2="520" y2="110" stroke="#E2E8F0" strokeDasharray="4" />

                    {semesterProgression.length > 1 && (
                      <polyline
                        fill="none"
                        stroke="#0D9488"
                        strokeWidth="3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points={semesterProgression.map((p) => `${p.x},${p.y}`).join(" ")}
                      />
                    )}

                    {semesterProgression.map((pt, idx) => (
                      <g key={idx}>
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r="5"
                          fill="#ffffff"
                          stroke="#0D9488"
                          strokeWidth="3"
                        />
                        <text
                          x={pt.x}
                          y={pt.y - 10}
                          fill="#334155"
                          fontSize="10"
                          textAnchor="middle"
                          fontWeight="bold"
                        >
                          {pt.gpa}
                        </text>
                        <text x={pt.x} y="135" fill="#64748B" fontSize="9" textAnchor="middle">
                          {pt.sem}
                        </text>
                      </g>
                    ))}
                  </svg>
                </div>
              )}
            </div>

            {/* Academic Attempt History */}
            <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-[0_4px_20px_rgba(0,0,0,0.03)]">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
                <div>
                  <h3 className="text-sm font-black text-slate-900">Academic attempt history</h3>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    placeholder="Filter..."
                    value={searchFilter}
                    onChange={(e) => setSearchFilter(e.target.value)}
                    className="bg-slate-50 border border-slate-200 text-xs px-3 py-1.5 rounded-xl text-slate-700 focus:outline-none focus:border-teal-500 w-28 sm:w-32"
                  />
                  <button
                    onClick={() => setIsModalOpen(true)}
                    className="bg-teal-50 hover:bg-teal-100/80 text-teal-800 border border-teal-200/80 text-xs font-bold px-3.5 py-1.5 rounded-xl transition shadow-2xs whitespace-nowrap"
                  >
                    Add attempt
                  </button>
                </div>
              </div>

              {filteredAttempts.length === 0 ? (
                <div className="py-8 text-center text-slate-400 text-xs">
                  No course attempts recorded... or use Fast Baseline Setup
                </div>
              ) : (
                <div className="overflow-x-auto mt-4">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="text-slate-400 border-b border-slate-100">
                        <th className="pb-3 font-semibold">COURSE</th>
                        <th className="pb-3 font-semibold">TERM</th>
                        <th className="pb-3 font-semibold">GRADE</th>
                        <th className="pb-3 font-semibold">FACULTY</th>
                        <th className="pb-3 font-semibold">RETAKE STATUS</th>
                        <th className="pb-3 font-semibold text-right">ACTION</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredAttempts.map((item) => (
                        <tr key={item.id} className="hover:bg-slate-50/70 transition">
                          <td className="py-3 font-bold text-slate-900">
                            {item.course_code}
                            <span className="block text-[11px] font-medium text-slate-500">
                              {item.course_title}
                            </span>
                          </td>
                          <td className="py-3 text-slate-600">{formatTerm(item.term)}</td>
                          <td className="py-3">
                            <span className="font-black text-teal-800 bg-teal-50 px-2.5 py-0.5 rounded-md border border-teal-200/80">
                              {item.grade}
                            </span>
                          </td>
                          <td className="py-3 text-slate-600 font-semibold">{item.faculty}</td>
                          <td className="py-3">
                            <span
                              className={`text-[10px] font-bold px-2.5 py-1 rounded-full ${
                                item.retake_status === "High-impact"
                                  ? "bg-amber-50 text-amber-800 border border-amber-200"
                                  : item.retake_status === "Moderate"
                                    ? "bg-cyan-50 text-cyan-800 border border-cyan-200"
                                    : item.retake_status === "Eligible"
                                      ? "bg-blue-50 text-blue-800 border border-blue-200"
                                      : "bg-slate-100 text-slate-600 border border-slate-200"
                              }`}
                            >
                              {item.retake_status}
                            </span>
                          </td>
                          <td className="py-3 text-right">
                            <button
                              onClick={() => handleDeleteAttempt(item.id)}
                              className="text-slate-400 hover:text-rose-600 font-bold text-xs p-1"
                            >
                              ✕
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Right Column (1 Col) - What-If & Targets */}
          <div className="space-y-6">
            {/* What-If Simulator */}
            <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-[0_4px_20px_rgba(0,0,0,0.03)]">
              <span className="text-[10px] font-black text-slate-400 tracking-wider uppercase">
                WHAT-IF SIMULATOR
              </span>
              <h3 className="text-base font-black text-slate-900 mt-0.5">Set your next target</h3>

              <div className="mt-4 bg-[#FAFBFD] border border-slate-200/80 p-5 rounded-2xl">
                <div className="flex items-center justify-between gap-3">
                  <div className="relative w-14 h-14 flex items-center justify-center shrink-0">
                    <svg className="w-full h-full -rotate-90" viewBox="0 0 36 36">
                      <circle cx="18" cy="18" r="14" fill="none" stroke="#E2E8F0" strokeWidth="3" />
                      <circle
                        cx="18"
                        cy="18"
                        r="14"
                        fill="none"
                        stroke="#0D9488"
                        strokeWidth="3"
                        strokeDasharray={`${gaugePercent}, 100`}
                        strokeLinecap="round"
                      />
                    </svg>
                    <span className="absolute text-[10px] font-black text-teal-800">
                      {Math.round(gaugePercent)}%
                    </span>
                  </div>

                  {/* Manual Editable Target CGPA Box */}
                  <div className="text-right">
                    <span className="text-[11px] text-slate-500 font-medium block mb-1">
                      Target CGPA (2.00 - 4.00)
                    </span>
                    <div className="inline-flex items-center bg-white border border-teal-300 focus-within:border-teal-600 rounded-xl px-2.5 py-1 shadow-2xs">
                      <span className="text-teal-600 text-xs font-bold mr-1">🎯</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={targetInputVal}
                        onChange={handleManualTargetChange}
                        onBlur={handleManualTargetBlur}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.currentTarget.blur();
                        }}
                        placeholder="3.50"
                        className="w-16 bg-transparent text-lg font-black text-slate-900 focus:outline-none text-right tracking-tight font-mono"
                      />
                    </div>
                  </div>
                </div>

                {/* Slider Controller */}
                <input
                  type="range"
                  min="2.00"
                  max="4.00"
                  step="0.01"
                  value={targetCgpa}
                  onChange={(e) => handleSliderTargetChange(parseFloat(e.target.value))}
                  className="w-full mt-4 accent-teal-600 cursor-pointer"
                />

                {/* Quick Target Presets */}
                <div className="mt-3 pt-3 border-t border-slate-200/70 flex items-center justify-between gap-1">
                  <span className="text-[10px] text-slate-500 font-bold">Quick:</span>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {TARGET_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => handleUpdateTarget(preset)}
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-lg border transition ${
                          Math.abs(targetCgpa - preset) < 0.01
                            ? "bg-slate-900 text-white border-slate-900 font-black shadow-xs"
                            : "bg-white hover:bg-slate-100 text-slate-700 border-slate-200/90"
                        }`}
                      >
                        {preset.toFixed(2)}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Target Status Banner */}
              <div className="mt-4 p-3.5 bg-rose-50/70 border border-rose-200/80 rounded-2xl">
                <span className="text-xs text-rose-800 font-black block">
                  {requiredGpaNum > 0
                    ? `${requiredGpaNum.toFixed(2)} GPA needed across ${enrolledCreditsCount || 9} credits`
                    : "Target Calculated"}
                </span>
                <p className="text-[11px] text-rose-700 font-medium mt-1">{requiredGpaSubtext}</p>
              </div>

              {/* TARGET GRADE PER COURSE */}
              <div className="mt-6 pt-4 border-t border-slate-100">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                  TARGET GRADE PER COURSE
                </span>
                <p className="text-[11px] text-slate-500 mt-1">
                  {isAchievable
                    ? `Minimum grade needed in each active course to hit ${targetCgpa.toFixed(2)}:`
                    : `Target ${targetCgpa.toFixed(2)} is mathematically impossible in ${enrolledCreditsCount} credits (Max possible: ${maxPossibleCgpa} with straight A's):`}
                </p>

                {courseGradePlan.length === 0 ? (
                  <div className="py-4 text-center text-slate-400 text-[11px]">
                    Enrol courses for{" "}
                    <strong className="text-slate-600">{formatTerm(activeTerm)}</strong> to generate
                    target grade requirements.
                  </div>
                ) : (
                  <div className="space-y-2 mt-3 text-xs">
                    {courseGradePlan.map((c) => (
                      <div
                        key={c.code}
                        className="flex items-center justify-between py-1.5 border-b border-slate-100"
                      >
                        <span className="font-bold text-slate-800">{c.code}</span>
                        <span
                          className={`font-bold text-xs px-2.5 py-0.5 rounded-lg border ${c.badgeColor}`}
                        >
                          {c.minGrade}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Recommended Retakes */}
            <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-[0_4px_20px_rgba(0,0,0,0.03)]">
              <span className="text-[10px] font-black text-slate-400 tracking-wider uppercase">
                SMART PRIORITY PLANNER
              </span>
              <h3 className="text-sm font-black text-slate-900 mt-0.5">Recommended Retakes</h3>

              {recommendedRetakes.length === 0 ? (
                <div className="py-4 text-slate-400 text-xs">
                  Great job! No low-grade courses found eligible for retake.
                </div>
              ) : (
                <div className="space-y-2 mt-3">
                  {recommendedRetakes.slice(0, 3).map((r) => (
                    <div
                      key={r.id}
                      className="p-3 bg-[#FAFBFD] border border-slate-200/80 rounded-xl flex items-center justify-between text-xs"
                    >
                      <div>
                        <span className="font-bold text-slate-800">{r.course_code}</span>
                        <span className="text-slate-500 text-[11px] ml-2">Grade: {r.grade}</span>
                      </div>
                      <span className="text-[10px] text-amber-800 font-bold bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200">
                        {r.retake_status}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between">
                <div>
                  <span className="text-xs font-bold text-slate-700 block">
                    Potential CGPA Boost
                  </span>
                  <span className="text-[10px] text-slate-400 font-medium">
                    If low grades retaken with 'A'
                  </span>
                </div>
                <span className="text-xl font-black text-teal-600">{potentialBoost}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: 🔥 RETAKE ROI LAB (Decision Comparator Only) */}
      {activeTab === "retake_lab" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left Column (2 Cols): Top Summary + Retake vs. New Course Comparator */}
          <div className="lg:col-span-2 space-y-6">
            {/* Top ROI Summary Card (Exact Overview Academic Standing Card Style) */}
            <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-[0_4px_20px_rgba(0,0,0,0.03)] relative overflow-hidden">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 items-center">
                <div>
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                    BEST PROJECTED CGPA
                  </span>
                  <div className="flex items-baseline gap-2 mt-1">
                    <span className="text-5xl md:text-6xl font-black text-slate-900 tracking-tight">
                      {totalCredits > 0 ? comparisonSummary.bestProjected.toFixed(2) : "0.00"}
                    </span>
                    <span className="text-xs text-teal-700 font-extrabold bg-teal-50 px-2 py-0.5 rounded-lg border border-teal-200/80">
                      +{comparisonSummary.bestGain.toFixed(2)}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5 border-l border-slate-100 sm:pl-6">
                  <div>
                    <span className="text-xs font-bold text-slate-800 block">
                      Current CGPA: {currentCgpa.toFixed(2)} ({totalCredits} Cr)
                    </span>
                    <span className="text-[11px] text-slate-400 font-medium block">
                      NSU rule: Best grade counts (below B+)
                    </span>
                  </div>
                  <div className="pt-1">
                    <span className="text-[11px] text-slate-400 block font-medium">
                      Saved Scenarios:
                    </span>
                    <span className="text-xs text-slate-700 font-semibold">
                      {comparisonSummary.totalSaved} comparison
                      {comparisonSummary.totalSaved === 1 ? "" : "s"}
                    </span>
                  </div>
                </div>

                <div className="space-y-1 sm:text-right border-l sm:border-l-0 border-slate-100 sm:pl-0">
                  <span className="text-[11px] text-slate-400 block font-semibold uppercase">
                    Comparator Results:
                  </span>
                  <span className="text-sm font-extrabold text-slate-900 block">
                    Retake Wins:{" "}
                    <span className="text-teal-600">{comparisonSummary.retakeWins}</span>
                  </span>
                  <span className="text-[11px] text-slate-500 block font-medium">
                    New Course Wins: {comparisonSummary.newCourseWins}
                  </span>
                </div>
              </div>

              {/* Tuition Waiver Status Bar */}
              <div
                className={`mt-5 rounded-2xl p-3.5 flex items-center justify-between gap-3 border ${
                  comparisonSummary.bestProjected >= 3.5
                    ? "bg-emerald-50/70 border-emerald-200/80 text-emerald-900"
                    : "bg-slate-50 border-slate-200/80 text-slate-600"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <span className="text-emerald-700 text-sm font-black">ⓘ</span>
                  <span className="text-xs font-semibold">
                    {totalCredits === 0
                      ? "Set your Fast Baseline Setup or add past attempts first to compare real CGPA lift."
                      : comparisonSummary.unlocksWaiver
                        ? "Your best saved scenario crosses the 3.50 tuition waiver threshold."
                        : comparisonSummary.bestProjected >= 3.5
                          ? "Waiver threshold protected: Projected CGPA stays ≥ 3.50."
                          : `Need +${(3.5 - comparisonSummary.bestProjected).toFixed(2)} more CGPA to reach the 3.50 waiver threshold.`}
                  </span>
                </div>
                <span
                  className={`text-[10px] font-black px-3 py-1 rounded-lg border uppercase tracking-wider shrink-0 ${
                    comparisonSummary.bestProjected >= 3.5
                      ? "bg-emerald-600 text-white border-emerald-600 shadow-xs"
                      : "bg-slate-200 text-slate-600 border-slate-300"
                  }`}
                >
                  {comparisonSummary.unlocksWaiver
                    ? "UNLOCKS WAIVER"
                    : comparisonSummary.bestProjected >= 3.5
                      ? "ELIGIBLE"
                      : "NOT ELIGIBLE"}
                </span>
              </div>
            </div>

            {/* DECISION COMPARATOR: Retake vs. New Course Comparator */}
            <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-[0_4px_20px_rgba(0,0,0,0.03)]">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
                <div>
                  <span className="text-[10px] font-black text-slate-400 tracking-wider uppercase">
                    DECISION COMPARATOR
                  </span>
                  <h3 className="text-sm font-black text-slate-900 mt-0.5">
                    Retake vs. New Course Comparator
                  </h3>
                </div>
                <span className="text-[10px] font-bold text-teal-800 bg-teal-50 px-2.5 py-1 rounded-lg border border-teal-200/80 self-start sm:self-auto">
                  NSU Rule: Retake Below B+ Only
                </span>
              </div>

              {/* Optional 1-click fill ONLY if real low-grade attempts exist in DB */}
              {eligibleAttemptsFromDb.length > 0 && (
                <div className="mt-4 flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] text-slate-500 font-semibold">
                    Fill Option A from your attempts:
                  </span>
                  {eligibleAttemptsFromDb.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => handleQuickFillCmpAttempt(a)}
                      className="text-[11px] font-bold bg-[#FAFBFD] hover:bg-teal-50 text-slate-700 hover:text-teal-800 border border-slate-200/90 hover:border-teal-300 px-2.5 py-1 rounded-xl transition"
                    >
                      {a.course_code} ({a.grade})
                    </button>
                  ))}
                </div>
              )}

              <form onSubmit={handleSaveComparison} className="mt-4 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Option A: Retake Course Inputs */}
                  <div
                    className={`p-5 rounded-2xl border transition space-y-3 ${
                      liveComparison.isReady && liveComparison.winner === "Retake"
                        ? "bg-teal-50/40 border-teal-300 shadow-2xs"
                        : "bg-[#FAFBFD] border-slate-200/80"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-black uppercase tracking-wider text-teal-700">
                        OPTION A • RETAKE COURSE
                      </span>
                      {liveComparison.isReady && liveComparison.winner === "Retake" && (
                        <span className="text-[10px] font-black bg-teal-600 text-white px-2 py-0.5 rounded-md">
                          HIGHER ROI
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="text-[10px] text-slate-500 font-bold uppercase block">
                          Course Code
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. ENG103"
                          value={cmpRetakeCode}
                          onChange={(e) => setCmpRetakeCode(e.target.value)}
                          className="w-full bg-white border border-slate-200 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 uppercase font-bold"
                          required
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-500 font-bold uppercase block">
                          Credits
                        </label>
                        <input
                          type="number"
                          min="1"
                          max="4"
                          placeholder="1 - 4"
                          value={cmpRetakeCredits}
                          onChange={(e) => setCmpRetakeCredits(e.target.value)}
                          className="w-full bg-white border border-slate-200 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 font-bold"
                          required
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="text-[10px] text-slate-500 font-bold uppercase block">
                          Current Grade
                        </label>
                        <select
                          value={cmpRetakeCurrentGrade}
                          onChange={(e) => {
                            setCmpRetakeCurrentGrade(e.target.value);
                            setCmpRetakeTargetGrade("");
                          }}
                          className="w-full bg-white border border-slate-200 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 font-semibold cursor-pointer"
                          required
                        >
                          <option value="">Select</option>
                          {RETAKE_ELIGIBLE_GRADES.map((g) => (
                            <option key={g} value={g}>
                              {g} ({gradePoints[g].toFixed(1)})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-500 font-bold uppercase block">
                          Target Grade
                        </label>
                        <select
                          value={cmpRetakeTargetGrade}
                          onChange={(e) => setCmpRetakeTargetGrade(e.target.value)}
                          disabled={!cmpRetakeCurrentGrade}
                          className="w-full bg-white border border-slate-200 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 font-semibold cursor-pointer disabled:opacity-50"
                          required
                        >
                          <option value="">Select</option>
                          {Object.keys(gradePoints)
                            .filter(
                              (g) =>
                                !cmpRetakeCurrentGrade ||
                                gradePoints[g] > gradePoints[cmpRetakeCurrentGrade],
                            )
                            .map((g) => (
                              <option key={g} value={g}>
                                {g} ({gradePoints[g].toFixed(1)})
                              </option>
                            ))}
                        </select>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-slate-200/70 flex items-end justify-between">
                      <div>
                        <span className="text-[10px] text-slate-400 font-bold uppercase block">
                          Projected CGPA
                        </span>
                        <span className="text-2xl font-black text-slate-900">
                          {liveComparison.isReady ? liveComparison.retakeProjected.toFixed(3) : "—"}
                        </span>
                      </div>
                      <span className="text-xs font-black text-teal-700">
                        {liveComparison.isReady
                          ? `+${liveComparison.retakeGain.toFixed(3)} lift`
                          : "Waiting for input"}
                      </span>
                    </div>
                  </div>

                  {/* Option B: New Course Inputs */}
                  <div
                    className={`p-5 rounded-2xl border transition space-y-3 ${
                      liveComparison.isReady && liveComparison.winner === "New Course"
                        ? "bg-teal-50/40 border-teal-300 shadow-2xs"
                        : "bg-[#FAFBFD] border-slate-200/80"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                        OPTION B • NEW COURSE
                      </span>
                      {liveComparison.isReady && liveComparison.winner === "New Course" && (
                        <span className="text-[10px] font-black bg-slate-900 text-white px-2 py-0.5 rounded-md">
                          HIGHER ROI
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="text-[10px] text-slate-500 font-bold uppercase block">
                          Course Code
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. CSE445"
                          value={cmpNewCode}
                          onChange={(e) => setCmpNewCode(e.target.value)}
                          className="w-full bg-white border border-slate-200 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 uppercase font-bold"
                          required
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-500 font-bold uppercase block">
                          Credits
                        </label>
                        <input
                          type="number"
                          min="1"
                          max="4"
                          placeholder="1 - 4"
                          value={cmpNewCredits}
                          onChange={(e) => setCmpNewCredits(e.target.value)}
                          className="w-full bg-white border border-slate-200 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 font-bold"
                          required
                        />
                      </div>
                    </div>

                    <div>
                      <label className="text-[10px] text-slate-500 font-bold uppercase block">
                        Expected Grade
                      </label>
                      <select
                        value={cmpNewGrade}
                        onChange={(e) => setCmpNewGrade(e.target.value)}
                        className="w-full bg-white border border-slate-200 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 font-semibold cursor-pointer"
                        required
                      >
                        <option value="">Select expected grade</option>
                        {Object.keys(gradePoints).map((g) => (
                          <option key={g} value={g}>
                            {g} ({gradePoints[g].toFixed(1)})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="pt-3 border-t border-slate-200/70 flex items-end justify-between">
                      <div>
                        <span className="text-[10px] text-slate-400 font-bold uppercase block">
                          Projected CGPA
                        </span>
                        <span className="text-2xl font-black text-slate-900">
                          {liveComparison.isReady
                            ? liveComparison.newCourseProjected.toFixed(3)
                            : "—"}
                        </span>
                      </div>
                      <span
                        className={`text-xs font-black ${
                          !liveComparison.isReady
                            ? "text-slate-400"
                            : liveComparison.newCourseGain >= 0
                              ? "text-slate-700"
                              : "text-rose-600"
                        }`}
                      >
                        {liveComparison.isReady
                          ? `${liveComparison.newCourseGain >= 0 ? "+" : ""}${liveComparison.newCourseGain.toFixed(3)} lift`
                          : "Waiting for input"}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Live Verdict + Save Comparison Button */}
                <div className="p-4 bg-slate-50 border border-slate-200/80 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-xs text-slate-700 leading-relaxed">
                    <strong className="text-slate-900 font-black">Verdict: </strong>
                    {totalCredits === 0 ? (
                      <span>
                        Set your Fast Baseline Setup or add past attempts first to compare CGPA
                        lift.
                      </span>
                    ) : !liveComparison.isReady ? (
                      <span>
                        Fill in both Option A (Retake) and Option B (New Course) to compute the
                        mathematical winner.
                      </span>
                    ) : liveComparison.winner === "Retake" ? (
                      <span>
                        Retaking{" "}
                        <strong className="text-teal-700">
                          {cmpRetakeCode.trim().toUpperCase() || "Option A"}
                        </strong>{" "}
                        beats taking{" "}
                        <strong className="text-slate-900">
                          {cmpNewCode.trim().toUpperCase() || "Option B"}
                        </strong>{" "}
                        by{" "}
                        <strong className="text-teal-700">
                          +{liveComparison.diff.toFixed(3)} CGPA
                        </strong>
                        {liveComparison.multiplier
                          ? ` (${liveComparison.multiplier}x stronger impact)`
                          : ""}
                        .
                      </span>
                    ) : liveComparison.winner === "New Course" ? (
                      <span>
                        Taking new course{" "}
                        <strong className="text-slate-900">
                          {cmpNewCode.trim().toUpperCase() || "Option B"}
                        </strong>{" "}
                        beats retaking by{" "}
                        <strong className="text-teal-700">
                          +{liveComparison.diff.toFixed(3)} CGPA
                        </strong>
                        .
                      </span>
                    ) : (
                      <span>Both options yield the exact same CGPA impact.</span>
                    )}
                  </div>

                  <button
                    type="submit"
                    className="bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold px-4 py-2 rounded-xl transition shrink-0 shadow-xs"
                  >
                    + Save Comparison
                  </button>
                </div>

                {cmpError && (
                  <p className="text-xs text-rose-600 font-semibold bg-rose-50 border border-rose-200 px-3 py-2 rounded-xl">
                    {cmpError}
                  </p>
                )}
                {cmpSuccess && (
                  <p className="text-xs text-emerald-700 font-semibold bg-emerald-50 border border-emerald-200 px-3 py-2 rounded-xl">
                    {cmpSuccess}
                  </p>
                )}
              </form>
            </div>
          </div>

          {/* Right Column (1 Col): Saved Comparisons (From D1 DB) + Official NSU Policy */}
          <div className="space-y-6">
            <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-[0_4px_20px_rgba(0,0,0,0.03)]">
              <span className="text-[10px] font-black text-slate-400 tracking-wider uppercase">
                SAVED IN CLOUDFLARE D1
              </span>
              <h3 className="text-base font-black text-slate-900 mt-0.5">Saved Comparisons</h3>

              <div className="mt-4 bg-[#FAFBFD] border border-slate-200/80 p-4 rounded-2xl grid grid-cols-2 gap-3 text-xs">
                <div>
                  <span className="text-[10px] text-slate-400 font-bold uppercase block">
                    Retake Wins
                  </span>
                  <span className="text-base font-black text-teal-600">
                    {comparisonSummary.retakeWins}
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-[10px] text-slate-400 font-bold uppercase block">
                    New Course Wins
                  </span>
                  <span className="text-base font-black text-slate-900">
                    {comparisonSummary.newCourseWins}
                  </span>
                </div>
              </div>

              <div className="mt-5 pt-4 border-t border-slate-100">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                    HISTORY ({retakeComparisons.length})
                  </span>
                </div>

                {retakeComparisons.length === 0 ? (
                  <div className="py-8 px-3 text-center text-slate-400 text-xs bg-[#FAFBFD] rounded-2xl border border-dashed border-slate-200">
                    No comparisons saved yet. Fill Option A and Option B on the left and click{" "}
                    <strong className="text-slate-700">+ Save Comparison</strong>.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {retakeComparisons.map((cmp) => (
                      <div
                        key={cmp.id}
                        className="p-3.5 bg-[#FAFBFD] border border-slate-200/80 rounded-2xl flex items-start justify-between gap-2 hover:border-teal-300 transition"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-black text-slate-900">
                              {cmp.retake_course_code}
                            </span>
                            <span className="text-[10px] text-slate-400 font-bold">vs</span>
                            <span className="text-xs font-black text-slate-800">
                              {cmp.new_course_code}
                            </span>
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-md border ${
                                cmp.winner === "Retake"
                                  ? "bg-teal-50 text-teal-800 border-teal-200/80"
                                  : "bg-slate-100 text-slate-700 border-slate-200"
                              }`}
                            >
                              {cmp.winner}
                            </span>
                          </div>
                          <span className="block text-[10px] text-slate-500 font-medium">
                            Retake ({cmp.retake_credits} Cr): {cmp.retake_current_grade} →{" "}
                            {cmp.retake_target_grade}
                          </span>
                          <span className="block text-[10px] text-slate-500 font-medium">
                            New ({cmp.new_credits} Cr): Expected {cmp.new_expected_grade}
                          </span>
                          <span className="block text-[10px] font-mono font-bold text-teal-700">
                            +{Number(cmp.retake_gain).toFixed(3)} vs{" "}
                            {Number(cmp.new_course_gain) >= 0 ? "+" : ""}
                            {Number(cmp.new_course_gain).toFixed(3)} CGPA
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleDeleteComparison(cmp.id)}
                          className="text-slate-400 hover:text-rose-600 font-bold text-xs px-1.5 py-0.5"
                          title="Delete comparison"
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Official NSU Retake Policy Card (CSE327 Proposal Table 3) */}
            <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-[0_4px_20px_rgba(0,0,0,0.03)]">
              <span className="text-[10px] font-black text-slate-400 tracking-wider uppercase">
                OFFICIAL NSU POLICY
              </span>
              <h3 className="text-sm font-black text-slate-900 mt-0.5">Grading & Retake Rules</h3>
              <ul className="mt-3 space-y-2 text-[11px] text-slate-600 font-medium leading-relaxed">
                <li>
                  • Retakes are allowed only while the best grade is below{" "}
                  <strong className="text-slate-800">B+ (3.30)</strong>.
                </li>
                <li>
                  • Only the <strong className="text-slate-800">best grade</strong> counts; course
                  credits are counted once.
                </li>
                <li>
                  • <strong className="text-slate-800">F (0.0)</strong> counts in CGPA but earns 0
                  graduation credits.
                </li>
                <li>
                  • <strong className="text-slate-800">I / W</strong> grades are excluded and never
                  block a retake.
                </li>
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* Modal 1: Fast Baseline Setup Modal */}
      {isBaselineModalOpen && (
        <div className="fixed inset-0 bg-slate-900/30 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-slate-200/90 rounded-3xl w-full max-w-sm p-6 shadow-xl relative">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-black text-slate-900">⚡ Fast Baseline Setup</h3>
              <button
                onClick={() => setIsBaselineModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveBaseline} className="mt-4 space-y-4">
              <div>
                <label className="text-xs text-slate-700 font-bold">Completed Credits So Far</label>
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  placeholder="e.g. 96"
                  value={baseCreditsInput}
                  onChange={(e) => setBaseCreditsInput(e.target.value.replace(/[^0-9]/g, ""))}
                  className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 mt-1.5 focus:outline-none focus:border-teal-600 font-bold"
                  required
                />
                <span className="text-[11px] text-slate-400 mt-1 block font-medium">
                  Total credits completed up to previous semester.
                </span>
              </div>

              <div>
                <label className="text-xs text-slate-700 font-bold">Current CGPA</label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="e.g. 3.40"
                  value={baseCgpaInput}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === "" || /^\d*\.?\d*$/.test(val)) {
                      setBaseCgpaInput(val);
                    }
                  }}
                  className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 mt-1.5 focus:outline-none focus:border-teal-600 font-bold"
                  required
                />
                <span className="text-[11px] text-slate-400 mt-1 block font-medium">
                  Your recorded cumulative GPA.
                </span>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsBaselineModalOpen(false)}
                  className="text-xs text-slate-500 hover:text-slate-800 px-3 py-2 font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition shadow-xs"
                >
                  Save Baseline
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 2: Add Attempt */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-slate-900/30 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-slate-200/90 rounded-3xl w-full max-w-md p-6 shadow-xl relative">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-black text-slate-900">Add Academic Attempt</h3>
              <button
                onClick={() => setIsModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleAddAttempt} className="mt-4 space-y-4">
              <div>
                <label className="text-xs text-slate-700 font-bold">Course Code</label>
                <input
                  type="text"
                  placeholder="e.g. CSE225"
                  value={courseCode}
                  onChange={(e) => setCourseCode(e.target.value)}
                  className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 uppercase font-bold"
                  required
                />
              </div>

              <div>
                <label className="text-xs text-slate-700 font-bold">Course Title</label>
                <input
                  type="text"
                  placeholder="e.g. Data Structures & Algorithms"
                  value={courseTitle}
                  onChange={(e) => setCourseTitle(e.target.value)}
                  className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-slate-700 font-bold">Grade</label>
                  <select
                    value={grade}
                    onChange={(e) => setGrade(e.target.value)}
                    className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 font-semibold"
                  >
                    {Object.keys(gradePoints).map((g) => (
                      <option key={g} value={g}>
                        {g} ({gradePoints[g]})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs text-slate-700 font-bold">Credits</label>
                  <input
                    type="number"
                    value={credits}
                    onChange={(e) => setCredits(parseInt(e.target.value, 10) || 3)}
                    className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 font-bold"
                    min="1"
                    max="4"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-slate-700 font-bold">Faculty Initial</label>
                  <input
                    type="text"
                    placeholder="e.g. TAS"
                    value={faculty}
                    onChange={(e) => setFaculty(e.target.value)}
                    className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 uppercase font-semibold"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-700 font-bold">Term</label>
                  <select
                    value={term}
                    onChange={(e) => setTerm(e.target.value)}
                    className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 font-semibold"
                  >
                    {allTerms.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="text-xs text-slate-500 hover:text-slate-800 px-4 py-2 font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold px-5 py-2.5 rounded-xl transition shadow-xs"
                >
                  Save Attempt
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 3: Enroll Current Course */}
      {isEnrollModalOpen && (
        <div className="fixed inset-0 bg-slate-900/30 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-slate-200/90 rounded-3xl w-full max-w-md p-6 shadow-xl relative">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-black text-slate-900">
                Enroll In {formatTerm(activeTerm)}
              </h3>
              <button
                onClick={() => setIsEnrollModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleEnrollCourse} className="mt-4 space-y-4">
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="text-xs text-slate-700 font-bold">Course Code</label>
                  <input
                    type="text"
                    placeholder="e.g. CSE327"
                    value={enCode}
                    onChange={(e) => setEnCode(e.target.value)}
                    className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 uppercase font-bold"
                    required
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-700 font-bold">Section</label>
                  <input
                    type="number"
                    value={enSection}
                    onChange={(e) => setEnSection(parseInt(e.target.value, 10) || 1)}
                    className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 font-bold"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs text-slate-700 font-bold">Course Title</label>
                <input
                  type="text"
                  placeholder="e.g. Software Engineering"
                  value={enTitle}
                  onChange={(e) => setEnTitle(e.target.value)}
                  className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-slate-700 font-bold">Faculty Initial</label>
                  <input
                    type="text"
                    placeholder="e.g. AFE"
                    value={enFaculty}
                    onChange={(e) => setEnFaculty(e.target.value)}
                    className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 uppercase font-semibold"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-700 font-bold">Credits</label>
                  <input
                    type="number"
                    value={enCredits}
                    onChange={(e) => setEnCredits(parseInt(e.target.value, 10) || 3)}
                    className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 font-bold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-slate-700 font-bold">Days & Time</label>
                  <input
                    type="text"
                    placeholder="e.g. ST 11:20 AM - 12:50 PM"
                    value={enSchedule}
                    onChange={(e) => setEnSchedule(e.target.value)}
                    className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-700 font-bold">Room</label>
                  <input
                    type="text"
                    placeholder="e.g. SAC 402"
                    value={enRoom}
                    onChange={(e) => setEnRoom(e.target.value)}
                    className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2 text-xs text-slate-900 mt-1 focus:outline-none focus:border-teal-600"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setIsEnrollModalOpen(false)}
                  className="text-xs text-slate-500 hover:text-slate-800 px-4 py-2 font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold px-5 py-2.5 rounded-xl transition shadow-xs"
                >
                  Enroll Course
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 4: Custom Semester Input Modal */}
      {isCustomTermModalOpen && (
        <div className="fixed inset-0 bg-slate-900/30 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-slate-200/90 rounded-3xl w-full max-w-sm p-6 shadow-xl relative">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-black text-slate-900">Add Custom Semester</h3>
              <button
                onClick={() => setIsCustomTermModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateCustomTerm} className="mt-4 space-y-4">
              <div>
                <label className="text-xs text-slate-700 font-bold">Semester Name & Year</label>
                <input
                  type="text"
                  placeholder="e.g. Spring 2027 or Fall 2021"
                  value={customTermInput}
                  onChange={(e) => setCustomTermInput(e.target.value)}
                  className="w-full bg-[#FAFBFD] border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 mt-1.5 focus:outline-none focus:border-teal-600 font-semibold"
                  autoFocus
                  required
                />
                <p className="text-[11px] text-slate-400 mt-1 font-medium">
                  This will be added to your active semester options list.
                </p>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsCustomTermModalOpen(false)}
                  className="text-xs text-slate-500 hover:text-slate-800 px-3 py-2 font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition shadow-xs"
                >
                  Add & Select
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

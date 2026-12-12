import {
  useState,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useCallback,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm, useWatch, type Resolver } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ApiError, errorMessage, OfflineError } from "@/lib/api";
import { toastFirstFieldError } from "@/lib/formErrors";
import { toast } from "@/lib/toast";
import {
  cgpaAttemptFormSchema,
  cgpaProfileInputSchema,
  cgpaTargetInputSchema,
  CGPA_TARGET_DEFAULT,
  CGPA_TARGET_MAX,
  CGPA_TARGET_MIN,
  cgpaEnrollInputSchema,
  retakeComparisonFormSchema,
  retakeComparisonSchema,
  type CgpaAttemptFormInput,
  type CgpaProfileInput,
  type CgpaTargetInput,
  type RetakeComparisonFormInput,
} from "../../../../shared/schemas/cgpa";
import { gradePoints, NSU_SCALE } from "../../../../shared/grading";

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

interface CoachMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
}

interface SpeechRecognitionResultItem {
  transcript: string;
}

interface SpeechRecognitionEventLike {
  resultIndex?: number;
  results: ArrayLike<ArrayLike<SpeechRecognitionResultItem> & { isFinal?: boolean }>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionInstance {
  lang: string;
  continuous?: boolean;
  interimResults: boolean;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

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
const TARGET_SAVE_DEBOUNCE_MS = 400;
const COACH_INPUT_MAX_HEIGHT = 160; // ceiling: Keep the composer from pushing chat history out of view.
const RETAKE_ELIGIBLE_GRADES: RetakeComparisonFormInput["retakeCurrentGrade"][] = [
  "B",
  "B-",
  "C+",
  "C",
  "C-",
  "D+",
  "D",
  "F",
];
const combineTranscript = (...parts: string[]) =>
  parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
const ATTEMPT_FORM_DEFAULTS: CgpaAttemptFormInput = {
  courseCode: "",
  courseTitle: "",
  term: "Fall 2026",
  grade: "A",
  credits: 3,
  faculty: "",
};

const formatTerm = (raw: string): string => {
  if (!raw) return "";
  const cleaned = raw.trim();
  const match = cleaned.match(/^([a-zA-Z]+)\s*(\d{4})$/);
  if (match) {
    const season = match[1].charAt(0).toUpperCase() + match[1].slice(1).toLowerCase();
    return `${season} ${match[2]}`;
  }
  return cleaned;
};

export default function CgpaPage() {
  const [activeTab, setActiveTab] = useState<SubTab>("overview");

  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [currentCourses, setCurrentCourses] = useState<CurrentCourse[]>([]);
  const [targetCgpa, setTargetCgpa] = useState<number>(CGPA_TARGET_DEFAULT);
  const savedTarget = useRef<number>(CGPA_TARGET_DEFAULT);
  const [targetInputVal, setTargetInputVal] = useState<string>(CGPA_TARGET_DEFAULT.toFixed(2));
  const [activeTerm, setActiveTerm] = useState<string>("Fall 2026");
  const [profile, setProfile] = useState<ProfileState>({ prior_credits: 0, prior_cgpa: 0 });
  const [userCreatedTerms, setUserCreatedTerms] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  const [retakeComparisons, setRetakeComparisons] = useState<RetakeComparison[]>([]);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isEnrollModalOpen, setIsEnrollModalOpen] = useState(false);
  const [isCustomTermModalOpen, setIsCustomTermModalOpen] = useState(false);
  const [isBaselineModalOpen, setIsBaselineModalOpen] = useState(false);
  const [customTermInput, setCustomTermInput] = useState("");
  const [searchFilter, setSearchFilter] = useState("");

  // Visible Voice + Text Chat Box State
  const [coachInput, setCoachInput] = useState("");
  const [voiceOverEnabled, setVoiceOverEnabled] = useState(true);
  const [voiceLang, setVoiceLang] = useState<"en-US" | "bn-BD">("en-US");
  const [isListening, setIsListening] = useState(false);
  const [coachMessages, setCoachMessages] = useState<CoachMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      text: "Ask by text or voice in English or Bangla about your target GPA, 3.50 waiver gap, or retake boost.",
    },
  ]);

  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingMsgText, setEditingMsgText] = useState<string>("");

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const manualStopRef = useRef<boolean>(false);
  const committedTranscriptRef = useRef<string>("");
  const currentTranscriptRef = useRef<string>("");
  const voiceBaseTextRef = useRef<string>("");
  const submitAfterVoiceRef = useRef(false);
  const coachInputRef = useRef<HTMLTextAreaElement | null>(null);

  const baselineForm = useForm<CgpaProfileInput>({
    resolver: zodResolver(cgpaProfileInputSchema) as Resolver<CgpaProfileInput>,
    defaultValues: { priorCredits: 0, priorCgpa: 0 },
  });
  const targetForm = useForm<CgpaTargetInput>({
    resolver: zodResolver(cgpaTargetInputSchema) as Resolver<CgpaTargetInput>,
    defaultValues: { targetCgpa: CGPA_TARGET_DEFAULT },
  });
  const attemptForm = useForm<CgpaAttemptFormInput>({
    resolver: zodResolver(cgpaAttemptFormSchema) as Resolver<CgpaAttemptFormInput>,
    defaultValues: ATTEMPT_FORM_DEFAULTS,
  });
  const comparisonForm = useForm<RetakeComparisonFormInput>({
    resolver: zodResolver(retakeComparisonFormSchema) as Resolver<RetakeComparisonFormInput>,
    defaultValues: { retakeCourseCode: "", newCourseCode: "" },
  });
  const resetBaseline = baselineForm.reset;
  const resetTarget = targetForm.reset;
  const cmpRetakeCode =
    useWatch({ control: comparisonForm.control, name: "retakeCourseCode" }) ?? "";
  const cmpRetakeCredits = useWatch({ control: comparisonForm.control, name: "retakeCredits" });
  const cmpRetakeCurrentGrade =
    useWatch({ control: comparisonForm.control, name: "retakeCurrentGrade" }) ?? "";
  const cmpRetakeTargetGrade =
    useWatch({ control: comparisonForm.control, name: "retakeTargetGrade" }) ?? "";
  const cmpNewCode = useWatch({ control: comparisonForm.control, name: "newCourseCode" }) ?? "";
  const cmpNewCredits = useWatch({ control: comparisonForm.control, name: "newCredits" });
  const cmpNewGrade = useWatch({ control: comparisonForm.control, name: "newExpectedGrade" }) ?? "";

  useLayoutEffect(() => {
    const textarea = coachInputRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    const contentHeight = textarea.scrollHeight;
    textarea.style.height = `${Math.min(contentHeight, COACH_INPUT_MAX_HEIGHT)}px`;
    textarea.style.overflowY = contentHeight > COACH_INPUT_MAX_HEIGHT ? "auto" : "hidden";
  }, [coachInput]);

  const [enCode, setEnCode] = useState("");
  const [enTitle, setEnTitle] = useState("");
  const [enCreditsInput, setEnCreditsInput] = useState("3");
  const [enSectionInput, setEnSectionInput] = useState("1");
  const [enFaculty, setEnFaculty] = useState("");
  const [enSchedule, setEnSchedule] = useState("ST 09:40 AM - 11:10 AM");
  const [enRoom, setEnRoom] = useState("SAC 402");

  const openEnrollModal = () => {
    setEnSectionInput("1");
    setEnCreditsInput("3");
    setIsEnrollModalOpen(true);
  };

  const fetchDashboardData = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch("/api/cgpa/dashboard-data", { credentials: "include" });
      if (res.ok) {
        const data = await res.json();
        setAttempts(data.attempts || []);
        setCurrentCourses(data.enrolledCourses || []);
        setRetakeComparisons(data.retakeComparisons || []);
        if (data.targetCgpa !== null && data.targetCgpa !== undefined) {
          const t = Number(data.targetCgpa);
          setTargetCgpa(t);
          setTargetInputVal(t.toFixed(2));
          savedTarget.current = t;
          resetTarget({ targetCgpa: t });
        }
        if (data.profile) {
          const priorC = data.profile.prior_credits || 0;
          const priorG = data.profile.prior_cgpa || 0.0;
          setProfile({
            prior_credits: priorC,
            prior_cgpa: priorG,
            department: data.profile.department || "CSE",
          });
          resetBaseline({ priorCredits: priorC, priorCgpa: priorG });
        }
      }
    } catch {
      toast.error("Could not load CGPA dashboard data.");
    } finally {
      setLoading(false);
    }
  }, [resetBaseline, resetTarget]);

  useEffect(() => {
    void Promise.resolve().then(fetchDashboardData);
  }, [fetchDashboardData]);

  useEffect(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.getVoices();
    }
    return () => {
      manualStopRef.current = true;
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // Ignore cleanup error
        }
      }
    };
  }, []);

  const allTerms = useMemo(() => {
    const termsMap = new Map<string, string>();
    STANDARD_CALENDAR_TERMS.forEach((t) => {
      const formatted = formatTerm(t);
      termsMap.set(formatted.toLowerCase(), formatted);
    });
    attempts.forEach((a) => {
      if (a.term) termsMap.set(formatTerm(a.term).toLowerCase(), formatTerm(a.term));
    });
    currentCourses.forEach((c) => {
      if (c.term) termsMap.set(formatTerm(c.term).toLowerCase(), formatTerm(c.term));
    });
    userCreatedTerms.forEach((t) => {
      termsMap.set(formatTerm(t).toLowerCase(), formatTerm(t));
    });
    if (activeTerm) {
      termsMap.set(formatTerm(activeTerm).toLowerCase(), formatTerm(activeTerm));
    }

    const seasonRank: Record<string, number> = { spring: 1, summer: 2, fall: 3 };
    return Array.from(termsMap.values()).sort((a, b) => {
      const [seasonA, yearA] = a.split(" ");
      const [seasonB, yearB] = b.split(" ");
      if (yearA !== yearB) return (parseInt(yearA, 10) || 0) - (parseInt(yearB, 10) || 0);
      return (seasonRank[seasonA?.toLowerCase()] || 0) - (seasonRank[seasonB?.toLowerCase()] || 0);
    });
  }, [attempts, currentCourses, userCreatedTerms, activeTerm]);

  const handleCreateCustomTerm = (e: FormEvent) => {
    e.preventDefault();
    if (!customTermInput.trim()) return;
    const formatted = formatTerm(customTermInput.trim());
    setUserCreatedTerms((prev) => [...prev, formatted]);
    setActiveTerm(formatted);
    attemptForm.setValue("term", formatted);
    setCustomTermInput("");
    setIsCustomTermModalOpen(false);
    toast.success(`Selected ${formatted}`);
  };

  const handleSaveBaseline = (event: FormEvent<HTMLFormElement>) => {
    void baselineForm.handleSubmit(async (values) => {
      try {
        const res = await fetch("/api/cgpa/profile", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(values),
        });
        const body: unknown = await res.json().catch(() => null);
        if (!res.ok) throw new ApiError(res.status, body);
        setIsBaselineModalOpen(false);
        await fetchDashboardData();
        toast.success("Baseline saved.");
      } catch (error) {
        const failure = error instanceof TypeError ? new OfflineError() : error;
        toast.error(errorMessage(failure));
      }
    }, toastFirstFieldError)(event);
  };

  const activeTermCourses = useMemo(() => {
    const currentActiveFormatted = formatTerm(activeTerm).toLowerCase();
    return currentCourses.filter((c) => {
      if (!c.term) return true;
      return formatTerm(c.term).toLowerCase() === currentActiveFormatted;
    });
  }, [currentCourses, activeTerm]);

  const {
    currentCgpa,
    totalCredits,
    semesterProgression,
    recommendedRetakes,
    potentialBoost,
    bestRetakeCandidate,
  } = useMemo(() => {
    let earnedPoints = (profile.prior_credits || 0) * (profile.prior_cgpa || 0);
    let earnedCredits = profile.prior_credits || 0;
    const termMap: Record<string, { totalPoints: number; totalCredits: number }> = {};
    const retakesList: Attempt[] = [];

    attempts.forEach((a) => {
      earnedPoints += a.grade_point * a.credits;
      earnedCredits += a.credits;
      if (a.grade_point < 3.3) {
        retakesList.push(a);
      }
      const formattedTermName = formatTerm(a.term);
      if (!termMap[formattedTermName]) {
        termMap[formattedTermName] = { totalPoints: 0, totalCredits: 0 };
      }
      termMap[formattedTermName].totalPoints += a.grade_point * a.credits;
      termMap[formattedTermName].totalCredits += a.credits;
    });

    const cgpa = earnedCredits > 0 ? Number((earnedPoints / earnedCredits).toFixed(2)) : 0;
    const sortedRetakes = [...retakesList].sort(
      (a, b) => (4.0 - b.grade_point) * b.credits - (4.0 - a.grade_point) * a.credits,
    );

    const terms = Object.keys(termMap);
    const progression = terms.map((t, idx) => ({
      sem: t,
      gpa: Number((termMap[t].totalPoints / termMap[t].totalCredits).toFixed(2)),
      x: 30 + idx * (460 / Math.max(terms.length - 1, 1)),
      y:
        120 -
        Math.min(Math.max((termMap[t].totalPoints / termMap[t].totalCredits / 4.0) * 100, 20), 100),
    }));

    let hypotheticalPoints = earnedPoints;
    sortedRetakes.forEach((r) => {
      hypotheticalPoints += (4.0 - r.grade_point) * r.credits;
    });
    const boostedCgpa = earnedCredits > 0 ? hypotheticalPoints / earnedCredits : 0;
    const boostDiff = (boostedCgpa - cgpa).toFixed(2);

    return {
      currentCgpa: cgpa,
      totalCredits: earnedCredits,
      semesterProgression: progression,
      recommendedRetakes: sortedRetakes,
      potentialBoost: Number(boostDiff) > 0 ? `+${boostDiff}` : "+0.00",
      bestRetakeCandidate: sortedRetakes[0] ?? null,
    };
  }, [attempts, profile]);

  const enrolledCreditsCount = useMemo(
    () => activeTermCourses.reduce((sum, c) => sum + c.credits, 0),
    [activeTermCourses],
  );

  const { requiredGpaNum, requiredGpaSubtext, isAchievable } = useMemo(() => {
    const nextCredits = enrolledCreditsCount > 0 ? enrolledCreditsCount : 9;
    const neededPoints = targetCgpa * (totalCredits + nextCredits) - currentCgpa * totalCredits;
    const req = neededPoints / nextCredits;

    if (totalCredits === 0 && enrolledCreditsCount === 0) {
      return {
        requiredGpaNum: 0,
        requiredGpaSubtext: "Use Baseline Setup or Enrol Course to start planning.",
        isAchievable: true,
      };
    }
    if (req > 4.0) {
      return {
        requiredGpaNum: req,
        requiredGpaSubtext: `Needs ${req.toFixed(2)} GPA (> 4.00) in ${nextCredits} credits — consider a retake.`,
        isAchievable: false,
      };
    }
    if (req <= 0) {
      return {
        requiredGpaNum: 0,
        requiredGpaSubtext: "Target already met! Passing grades keep you on track.",
        isAchievable: true,
      };
    }
    return {
      requiredGpaNum: req,
      requiredGpaSubtext: `${req.toFixed(2)} GPA needed across ${nextCredits} credits`,
      isAchievable: true,
    };
  }, [targetCgpa, currentCgpa, totalCredits, enrolledCreditsCount]);

  const { courseGradePlan, maxPossibleCgpa } = useMemo(() => {
    if (activeTermCourses.length === 0) {
      return { courseGradePlan: [], maxPossibleCgpa: currentCgpa };
    }
    const totalTermCredits = activeTermCourses.reduce((sum, c) => sum + c.credits, 0);
    const maxPoints = currentCgpa * totalCredits + 4.0 * totalTermCredits;
    const maxCgpa = Number((maxPoints / (totalCredits + totalTermCredits)).toFixed(2));

    const plan = activeTermCourses.map((course) => {
      if (!isAchievable) {
        return {
          code: course.code,
          minGrade: "Aim: A (Max)",
          badgeTone: "bg-danger-soft text-danger",
        };
      }
      let recommendedLetter = "A";
      if (requiredGpaNum <= 2.0) recommendedLetter = "C";
      else if (requiredGpaNum <= 2.3) recommendedLetter = "C+";
      else if (requiredGpaNum <= 2.7) recommendedLetter = "B-";
      else if (requiredGpaNum <= 3.0) recommendedLetter = "B";
      else if (requiredGpaNum <= 3.3) recommendedLetter = "B+";
      else if (requiredGpaNum <= 3.7) recommendedLetter = "A-";
      return {
        code: course.code,
        minGrade: `Aim: ${recommendedLetter}`,
        badgeTone: "bg-brand-soft text-brand-ink",
      };
    });

    return { courseGradePlan: plan, maxPossibleCgpa: maxCgpa };
  }, [activeTermCourses, requiredGpaNum, isAchievable, currentCgpa, totalCredits]);

  const gaugePercent = Math.min(
    Math.max(((targetCgpa - CGPA_TARGET_MIN) / (CGPA_TARGET_MAX - CGPA_TARGET_MIN)) * 100, 5),
    100,
  );

  const targetSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const targetSaveSeq = useRef(0);
  const targetSaveAbort = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      if (targetSaveTimer.current) clearTimeout(targetSaveTimer.current);
    },
    [],
  );

  const saveTarget = async (value: number) => {
    const seq = ++targetSaveSeq.current;
    targetSaveAbort.current?.abort();
    const controller = new AbortController();
    targetSaveAbort.current = controller;
    try {
      const res = await fetch("/api/cgpa/target", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ targetCgpa: value }),
        signal: controller.signal,
      });
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) throw new ApiError(res.status, body);
      if (seq === targetSaveSeq.current) {
        savedTarget.current = value;
        targetForm.clearErrors("targetCgpa");
        toast.success("Target saved.");
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const failure = error instanceof TypeError ? new OfflineError() : error;
      const message = errorMessage(failure);
      targetForm.setError("targetCgpa", { type: "server", message });
      toast.error(message);
    }
  };

  const handleUpdateTarget = async (val: number) => {
    const clamped =
      Math.round(Math.min(Math.max(val, CGPA_TARGET_MIN), CGPA_TARGET_MAX) * 100) / 100;
    if (targetSaveTimer.current) clearTimeout(targetSaveTimer.current);
    setTargetCgpa(clamped);
    setTargetInputVal(clamped.toFixed(2));
    targetForm.setValue("targetCgpa", clamped, { shouldDirty: true });
    if (clamped !== savedTarget.current) {
      await saveTarget(clamped);
    }
  };

  const handleSliderTargetChange = (val: number) => {
    setTargetCgpa(val);
    setTargetInputVal(val.toFixed(2));
    targetForm.setValue("targetCgpa", val, { shouldDirty: true });
    if (targetSaveTimer.current) clearTimeout(targetSaveTimer.current);
    targetSaveTimer.current = setTimeout(() => void saveTarget(val), TARGET_SAVE_DEBOUNCE_MS);
  };

  const handleManualTargetChange = (e: ChangeEvent<HTMLInputElement>) => {
    const text = e.target.value;
    if (text === "" || /^\d*\.?\d*$/.test(text)) {
      setTargetInputVal(text);
      const parsed = parseFloat(text);
      if (!isNaN(parsed) && parsed >= CGPA_TARGET_MIN && parsed <= CGPA_TARGET_MAX) {
        setTargetCgpa(parsed);
      }
      targetForm.setValue("targetCgpa", parsed, { shouldDirty: true });
    }
  };

  const handleManualTargetBlur = () => {
    void targetForm.handleSubmit(
      (values) => handleUpdateTarget(values.targetCgpa),
      toastFirstFieldError,
    )();
  };

  const handleAddAttempt = (event: FormEvent<HTMLFormElement>) => {
    void attemptForm.handleSubmit(async (values) => {
      const courseCode = values.courseCode.trim().toUpperCase();
      const gp = gradePoints(values.grade);
      if (gp === null) {
        attemptForm.setError("grade", {
          type: "validate",
          message: "Choose a grade with grade points.",
        });
        toast.error("Choose a grade with grade points.");
        return;
      }
      const retakeStatus =
        gp < 2.0
          ? "High-impact"
          : gp <= 2.5
            ? "Moderate"
            : gp < 3.3
              ? "Eligible"
              : "Not recommended";

      const payload = {
        courseCode,
        courseTitle: values.courseTitle.trim() || courseCode,
        term: formatTerm(values.term),
        grade: values.grade,
        gradePoint: gp,
        credits: values.credits,
        faculty: values.faculty?.trim().toUpperCase() || "TBA",
        retakeStatus,
      };
      try {
        const res = await fetch("/api/cgpa/attempt", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(payload),
        });
        const body: unknown = await res.json().catch(() => null);
        if (!res.ok) throw new ApiError(res.status, body);
        void fetchDashboardData();
        attemptForm.reset(ATTEMPT_FORM_DEFAULTS);
        setIsModalOpen(false);
        toast.success("Attempt added.");
      } catch (error) {
        const failure = error instanceof TypeError ? new OfflineError() : error;
        toast.error(errorMessage(failure));
      }
    }, toastFirstFieldError)(event);
  };

  const handleDeleteAttempt = async (id: string) => {
    const res = await fetch(`/api/cgpa/attempt/${id}`, {
      method: "DELETE",
      credentials: "include",
    });
    if (res.ok) {
      void fetchDashboardData();
      toast.success("Attempt removed.");
    } else {
      toast.error("Failed to remove attempt.");
    }
  };

  const handleEnrollCourse = async (e: FormEvent) => {
    e.preventDefault();
    const parsedSection = parseInt(enSectionInput.trim(), 10);
    const parsedCredits = parseInt(enCreditsInput.trim(), 10);

    const parsed = cgpaEnrollInputSchema.safeParse({
      code: enCode.trim().toUpperCase(),
      title: enTitle.trim() || enCode.trim().toUpperCase(),
      credits: isNaN(parsedCredits) ? 3 : parsedCredits,
      section: isNaN(parsedSection) ? 0 : parsedSection,
      faculty: enFaculty.trim().toUpperCase() || "TBA",
      schedule: enSchedule.trim(),
      room: enRoom.trim() || "TBA",
      term: formatTerm(activeTerm),
    });

    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message || "Check course code and section (1–99).");
      return;
    }

    try {
      const res = await fetch("/api/cgpa/enroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(parsed.data),
      });

      if (res.ok) {
        await fetchDashboardData();
        setEnCode("");
        setEnTitle("");
        setEnFaculty("");
        setEnSectionInput("1");
        setEnCreditsInput("3");
        setIsEnrollModalOpen(false);
        toast.success(`Enrolled ${parsed.data.code} (Sec ${parsed.data.section}).`);
      } else {
        let serverMsg = "";
        try {
          const errJson = (await res.json()) as { error?: string; message?: string };
          serverMsg = errJson?.error || errJson?.message || "";
        } catch {
          serverMsg = "";
        }
        toast.error(serverMsg || `Failed to enroll course (HTTP ${res.status}).`);
      }
    } catch {
      toast.error("Network error while enrolling course.");
    }
  };

  const handleDropCourse = async (id: string) => {
    const res = await fetch(`/api/cgpa/enroll/${id}`, {
      method: "DELETE",
      credentials: "include",
    });
    if (res.ok) {
      void fetchDashboardData();
      toast.success("Course dropped.");
    } else {
      toast.error("Failed to drop course.");
    }
  };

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

  const liveComparison = useMemo(() => {
    const rCr = cmpRetakeCredits ?? Number.NaN;
    const nCr = cmpNewCredits ?? Number.NaN;
    const rCurGp = cmpRetakeCurrentGrade ? gradePoints(cmpRetakeCurrentGrade) : null;
    const rTgtGp = cmpRetakeTargetGrade ? gradePoints(cmpRetakeTargetGrade) : null;
    const nGp = cmpNewGrade ? gradePoints(cmpNewGrade) : null;

    const isReady =
      Number.isFinite(rCr) &&
      rCr > 0 &&
      Number.isFinite(nCr) &&
      nCr > 0 &&
      rCurGp !== null &&
      rTgtGp !== null &&
      rTgtGp > rCurGp &&
      nGp !== null;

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
    const denomBefore = totalCredits > 0 ? totalCredits : rCr;
    const retakeProjected = Math.min(4.0, (basePoints + (rTgtGp - rCurGp) * rCr) / denomBefore);
    const retakeGain = totalCredits > 0 ? retakeProjected - currentCgpa : retakeProjected;

    const denomAfter = totalCredits + nCr;
    const newCourseProjected = denomAfter > 0 ? (basePoints + nGp * nCr) / denomAfter : 0;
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

  const comparisonSummary = useMemo(() => {
    const retakeWins = retakeComparisons.filter((c) => c.winner === "Retake").length;
    const newCourseWins = retakeComparisons.filter((c) => c.winner === "New Course").length;
    const bestGain = retakeComparisons.reduce((max, c) => {
      const top = Math.max(Number(c.retake_gain) || 0, Number(c.new_course_gain) || 0);
      return top > max ? top : max;
    }, 0);
    const bestProjected = Math.min(4.0, currentCgpa + bestGain);
    const unlocksWaiver = currentCgpa < 3.5 && bestProjected >= 3.5;

    return {
      totalSaved: retakeComparisons.length,
      retakeWins,
      newCourseWins,
      bestGain,
      bestProjected,
      unlocksWaiver,
    };
  }, [retakeComparisons, currentCgpa]);

  const handleQuickFillCmpAttempt = (attempt: Attempt) => {
    comparisonForm.setValue("retakeCourseCode", attempt.course_code.toUpperCase(), {
      shouldDirty: true,
    });
    comparisonForm.setValue("retakeCredits", attempt.credits, { shouldDirty: true });
    const currentGrade = RETAKE_ELIGIBLE_GRADES.find((grade) => grade === attempt.grade);
    if (currentGrade)
      comparisonForm.setValue("retakeCurrentGrade", currentGrade, { shouldDirty: true });
    comparisonForm.setValue("retakeTargetGrade", "A", { shouldDirty: true });
  };

  const handleSimulateBestRetake = () => {
    if (!bestRetakeCandidate) {
      toast.error("No eligible course below B+ found to simulate.");
      return;
    }
    handleQuickFillCmpAttempt(bestRetakeCandidate);
    setActiveTab("retake_lab");
    toast.success(`Loaded ${bestRetakeCandidate.course_code} in Retake ROI Lab.`);
  };

  const handleSaveComparison = (event: FormEvent<HTMLFormElement>) => {
    void comparisonForm.handleSubmit(async (values) => {
      const retakeCurrentGp = gradePoints(values.retakeCurrentGrade);
      const retakeTargetGp = gradePoints(values.retakeTargetGrade);
      const newExpectedGp = gradePoints(values.newExpectedGrade);
      if (retakeCurrentGp === null || retakeTargetGp === null || newExpectedGp === null) {
        toast.error("Choose valid grades for both options.");
        return;
      }

      const parsed = retakeComparisonSchema.safeParse({
        ...values,
        retakeCurrentGp,
        retakeTargetGp,
        newExpectedGp,
        retakeGain: liveComparison.retakeGain,
        newCourseGain: liveComparison.newCourseGain,
        winner: liveComparison.winner,
      });
      if (!parsed.success) {
        toast.error(parsed.error.issues[0]?.message ?? "Check the comparison fields.");
        return;
      }
      const payload = parsed.data;

      try {
        const res = await fetch("/api/cgpa/retake-comparison", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(payload),
        });
        const body: unknown = await res.json().catch(() => null);
        if (!res.ok) throw new ApiError(res.status, body);
        await fetchDashboardData();
        toast.success(`Saved ${payload.retakeCourseCode} vs ${payload.newCourseCode}.`);
        comparisonForm.reset({ retakeCourseCode: "", newCourseCode: "" });
      } catch (error) {
        const failure = error instanceof TypeError ? new OfflineError() : error;
        toast.error(errorMessage(failure));
      }
    }, toastFirstFieldError)(event);
  };

  const handleDeleteComparison = async (id: string) => {
    const res = await fetch(`/api/cgpa/retake-comparison/${id}`, {
      method: "DELETE",
      credentials: "include",
    });
    if (res.ok) {
      setRetakeComparisons((prev) => prev.filter((item) => item.id !== id));
      void fetchDashboardData();
      toast.success("Comparison deleted.");
    }
  };

  // Privacy-safe local AI Coach reply (never sends student ID or username)
  const buildCoachReply = (question: string): string => {
    const q = question.toLowerCase();
    const waiverGap = Math.max(0, 3.5 - currentCgpa);
    const isBangla = voiceLang === "bn-BD" || /[\u0980-\u09FF]/.test(question);

    if (isBangla) {
      if (q.includes("retake") || q.includes("রিটেক") || q.includes("boost")) {
        if (!bestRetakeCandidate) {
          return `আপনার বর্তমান CGPA ${currentCgpa.toFixed(2)} (${totalCredits} ক্রেডিট)। B+ (3.30)-এর নিচে কোনো রিটেকযোগ্য কোর্স নেই।`;
        }
        const lift =
          totalCredits > 0
            ? (
                ((4.0 - bestRetakeCandidate.grade_point) * bestRetakeCandidate.credits) /
                totalCredits
              ).toFixed(3)
            : "0.000";
        return `সবচেয়ে ভালো রিটেক কোর্স হলো ${bestRetakeCandidate.course_code} (বর্তমান গ্রেড ${bestRetakeCandidate.grade})। A পেলে CGPA প্রায় +${lift} বাড়তে পারে; সব ${recommendedRetakes.length}টি রিটেক করলে সম্ভাব্য বুস্ট ${potentialBoost}।`;
      }
      if (q.includes("waiver") || q.includes("3.5") || q.includes("ওয়েভার") || q.includes("ওয়েভার")) {
        return currentCgpa >= 3.5
          ? `আপনার CGPA ${currentCgpa.toFixed(2)} (${totalCredits} ক্রেডিট), যা ৩.৫০ ওয়েভার সীমার ভেতরে আছে।`
          : `আপনার বর্তমান CGPA ${currentCgpa.toFixed(2)}। ৩.৫০ ওয়েভার পেতে আরও ${waiverGap.toFixed(2)} পয়েন্ট প্রয়োজন। ${requiredGpaSubtext}`;
      }
      return `বর্তমান CGPA ${currentCgpa.toFixed(2)} (${totalCredits} ক্রেডিট), টার্গেট ${targetCgpa.toFixed(2)}। ${requiredGpaSubtext}${
        bestRetakeCandidate
          ? ` সেরা রিটেক অপশন: ${bestRetakeCandidate.course_code} (${bestRetakeCandidate.grade})।`
          : ""
      }`;
    }

    if (q.includes("retake") || q.includes("boost")) {
      if (!bestRetakeCandidate) {
        return `Your CGPA is ${currentCgpa.toFixed(2)} across ${totalCredits} credits, with no courses below B+ (3.30) eligible for retake.`;
      }
      const lift =
        totalCredits > 0
          ? (
              ((4.0 - bestRetakeCandidate.grade_point) * bestRetakeCandidate.credits) /
              totalCredits
            ).toFixed(3)
          : "0.000";
      return `Top retake: ${bestRetakeCandidate.course_code} (${bestRetakeCandidate.grade}) can lift CGPA by +${lift} for an A; all ${recommendedRetakes.length} retakes give ${potentialBoost}.`;
    }

    if (q.includes("waiver") || q.includes("3.5")) {
      return currentCgpa >= 3.5
        ? `You meet the 3.50 waiver threshold with ${currentCgpa.toFixed(2)} CGPA across ${totalCredits} credits.`
        : `You are ${waiverGap.toFixed(2)} points below 3.50 (current ${currentCgpa.toFixed(2)}). ${requiredGpaSubtext}`;
    }

    if (q.includes("target") || q.includes("gpa")) {
      return `Target ${targetCgpa.toFixed(2)} from ${currentCgpa.toFixed(2)} (${totalCredits} credits): ${requiredGpaSubtext}`;
    }

    return `Current CGPA ${currentCgpa.toFixed(2)} (${totalCredits} cr), Target ${targetCgpa.toFixed(2)}. ${requiredGpaSubtext}${
      bestRetakeCandidate
        ? ` Best retake: ${bestRetakeCandidate.course_code} (${bestRetakeCandidate.grade}).`
        : ""
    }`;
  };

  const speakReply = (text: string) => {
    if (!voiceOverEnabled || typeof window === "undefined" || !("speechSynthesis" in window))
      return;
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      const voices = window.speechSynthesis.getVoices();
      const hasBanglaChars = /[\u0980-\u09FF]/.test(text);
      const prefix = hasBanglaChars || voiceLang === "bn-BD" ? "bn" : "en";
      const matchedVoice = voices.find((v) => v.lang.toLowerCase().startsWith(prefix)) || voices[0];
      if (matchedVoice) {
        utterance.voice = matchedVoice;
        utterance.lang = matchedVoice.lang;
      } else {
        utterance.lang = hasBanglaChars ? "bn-BD" : voiceLang;
      }
      utterance.rate = 1.0;
      window.speechSynthesis.speak(utterance);
    } catch {
      // Ignore speech synthesis errors on unsupported environments
    }
  };

  const handleCoachSend = (rawText?: string, clearInput = rawText === undefined) => {
    const text = (rawText ?? coachInput).trim();
    if (!text) return;
    const reply = buildCoachReply(text);
    setCoachMessages((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, role: "user", text },
      { id: `a-${Date.now() + 1}`, role: "assistant", text: reply },
    ]);
    committedTranscriptRef.current = "";
    currentTranscriptRef.current = "";
    voiceBaseTextRef.current = "";
    submitAfterVoiceRef.current = false;
    if (clearInput) setCoachInput("");
    speakReply(reply);
  };

  const handleStartEditMessage = (msg: CoachMessage) => {
    setEditingMsgId(msg.id);
    setEditingMsgText(msg.text);
  };

  const handleSaveEditedMessage = (msgId: string) => {
    const updatedText = editingMsgText.trim();
    if (!updatedText) return;
    const updatedReply = buildCoachReply(updatedText);

    setCoachMessages((prev) => {
      const next: CoachMessage[] = [];
      for (let i = 0; i < prev.length; i += 1) {
        const current = prev[i];
        if (current.id === msgId) {
          next.push({ ...current, text: updatedText });
          const following = prev[i + 1];
          if (following && following.role === "assistant") {
            next.push({ ...following, text: updatedReply });
            i += 1;
          } else {
            next.push({
              id: `a-${Date.now()}`,
              role: "assistant",
              text: updatedReply,
            });
          }
        } else {
          next.push(current);
        }
      }
      return next;
    });

    setEditingMsgId(null);
    setEditingMsgText("");
    speakReply(updatedReply);
  };

  const finishVoiceRecognition = () => {
    manualStopRef.current = true;
    const activeRec = recognitionRef.current;
    if (!activeRec) {
      setIsListening(false);
      return;
    }

    try {
      activeRec.stop();
    } catch {
      recognitionRef.current = null;
      setIsListening(false);
      if (submitAfterVoiceRef.current) {
        submitAfterVoiceRef.current = false;
        handleCoachSend(coachInputRef.current?.value ?? "", true);
      }
      toast.error("Could not stop microphone.");
    }
  };

  const startVoiceRecognition = (langCode: "en-US" | "bn-BD") => {
    if (typeof window === "undefined") {
      setIsListening(false);
      return;
    }
    if (!window.isSecureContext) {
      setIsListening(false);
      toast.error("Voice mic requires HTTPS or localhost. Use tunnel URL on phone.");
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionConstructor;
      webkitSpeechRecognition?: SpeechRecognitionConstructor;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRec) {
      setIsListening(false);
      toast.error("Voice input is not supported in this browser.");
      return;
    }

    try {
      const recognition = new SpeechRec();
      recognition.lang = langCode;
      recognition.continuous = true;
      recognition.interimResults = true;
      recognitionRef.current = recognition;

      recognition.onresult = (event) => {
        if (recognitionRef.current !== recognition) return;
        let finalPart = "";
        let interimPart = "";
        for (let i = 0; i < event.results.length; i += 1) {
          const item = event.results[i];
          const textPiece = item?.[0]?.transcript || "";
          if (!textPiece) continue;
          if (item?.isFinal) {
            finalPart += `${textPiece} `;
          } else {
            interimPart += `${textPiece} `;
          }
        }
        const cleanedFinal = finalPart.replace(/\s+/g, " ").trim();
        const cleanedInterim = interimPart.replace(/\s+/g, " ").trim();
        committedTranscriptRef.current = cleanedFinal;
        currentTranscriptRef.current = cleanedInterim;
        setCoachInput(
          [voiceBaseTextRef.current, cleanedFinal, cleanedInterim]
            .filter(Boolean)
            .join(" ")
            .replace(/\s+/g, " ")
            .trim(),
        );
      };

      recognition.onerror = (event) => {
        if (recognitionRef.current !== recognition) return;
        const code = event?.error || "unknown";
        if (manualStopRef.current || code === "no-speech") {
          return;
        }
        manualStopRef.current = true;
        if (recognitionRef.current === recognition) recognitionRef.current = null;
        setIsListening(false);
        if (code === "not-allowed") {
          toast.error("Microphone permission denied. Allow mic in browser settings.");
        } else if (code === "language-not-supported") {
          toast.error("Selected voice language is not supported here. Switch EN/BN.");
        } else {
          toast.error(`Voice error (${code}). Review the transcript or type below.`);
        }
      };

      recognition.onend = () => {
        if (recognitionRef.current !== recognition) return;
        if (manualStopRef.current) {
          recognitionRef.current = null;
          setIsListening(false);
          const shouldSubmit = submitAfterVoiceRef.current;
          submitAfterVoiceRef.current = false;
          if (shouldSubmit) {
            const text = combineTranscript(
              voiceBaseTextRef.current,
              committedTranscriptRef.current,
              currentTranscriptRef.current,
            );
            handleCoachSend(text, true);
          }
          return;
        }
        if (!manualStopRef.current) {
          try {
            recognition.start();
          } catch {
            recognitionRef.current = null;
            setIsListening(false);
            toast.error("Could not continue voice recognition.");
          }
        }
      };

      recognition.start();
    } catch {
      manualStopRef.current = true;
      recognitionRef.current = null;
      setIsListening(false);
      toast.error("Could not start microphone.");
    }
  };

  const handleToggleVoice = () => {
    if (isListening) {
      finishVoiceRecognition();
      return;
    }
    manualStopRef.current = false;
    submitAfterVoiceRef.current = false;
    voiceBaseTextRef.current = coachInput.trim();
    committedTranscriptRef.current = "";
    currentTranscriptRef.current = "";
    setIsListening(true);
    startVoiceRecognition(voiceLang);
  };

  const handleSelectVoiceLang = (nextLang: "en-US" | "bn-BD") => {
    setVoiceLang(nextLang);
    if (isListening) {
      manualStopRef.current = false;
      voiceBaseTextRef.current = combineTranscript(
        voiceBaseTextRef.current,
        committedTranscriptRef.current,
        currentTranscriptRef.current,
      );
      committedTranscriptRef.current = "";
      currentTranscriptRef.current = "";
      setCoachInput(voiceBaseTextRef.current);
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // Ignore restart error
        }
      }
      startVoiceRecognition(nextLang);
    }
  };

  const filteredAttempts = attempts.filter(
    (a) =>
      a.course_code.toLowerCase().includes(searchFilter.toLowerCase()) ||
      a.course_title.toLowerCase().includes(searchFilter.toLowerCase()),
  );

  // Reusable Voice + Text Chat Box shown directly on the page
  const renderVoiceTextChatBox = () => (
    <section className="overflow-hidden rounded-panel bg-surface p-4 md:rounded-[24px] md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
        <div className="min-w-0">
          <span className="text-[11px] font-semibold tracking-wider text-brand-ink uppercase sm:text-[12px]">
            Voice &amp; Text Assistant
          </span>
          <h2 className="mt-0.5 truncate text-[16px] leading-[1.3] font-semibold text-ink sm:text-[18px]">
            CGPA &amp; Retake Chat
          </h2>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div
            role="group"
            aria-label="Voice language"
            className="flex items-center rounded-full bg-tint p-0.5"
          >
            <button
              type="button"
              onClick={() => handleSelectVoiceLang("en-US")}
              className={`min-h-[32px] rounded-full px-2.5 text-[11px] font-semibold transition ${
                voiceLang === "en-US"
                  ? "bg-brand text-primary-foreground"
                  : "text-soft hover:text-ink"
              }`}
            >
              EN
            </button>
            <button
              type="button"
              onClick={() => handleSelectVoiceLang("bn-BD")}
              className={`min-h-[32px] rounded-full px-2.5 text-[11px] font-semibold transition ${
                voiceLang === "bn-BD"
                  ? "bg-brand text-primary-foreground"
                  : "text-soft hover:text-ink"
              }`}
            >
              বাংলা
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              const next = !voiceOverEnabled;
              setVoiceOverEnabled(next);
              if (!next && typeof window !== "undefined" && "speechSynthesis" in window) {
                window.speechSynthesis.cancel();
              }
            }}
            className={`min-h-[34px] rounded-full px-3 text-[11px] font-semibold transition sm:text-[12px] ${
              voiceOverEnabled ? "bg-brand-soft text-brand-ink" : "bg-tint text-soft"
            }`}
          >
            {voiceOverEnabled ? "Voice Over: On" : "Voice Over: Off"}
          </button>
        </div>
      </div>

      {/* Quick Prompts */}
      <div className="mt-3 flex flex-wrap gap-1.5">
        {["Best retake?", "Waiver status?", "Target GPA plan"].map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => handleCoachSend(prompt)}
            className="min-h-[34px] rounded-full bg-tint px-3 text-[11px] font-semibold text-ink transition hover:bg-brand-soft hover:text-brand-ink sm:text-[12px]"
          >
            {prompt}
          </button>
        ))}
      </div>

      {/* Chat Thread */}
      <div className="mt-3 max-h-72 space-y-2.5 overflow-y-auto rounded-row bg-tint p-3">
        {coachMessages.map((msg) => {
          const isUser = msg.role === "user";
          const isEditingThis = isUser && editingMsgId === msg.id;

          if (!isUser) {
            return (
              <div
                key={msg.id}
                className="mr-3 rounded-row bg-surface px-3.5 py-2.5 text-[13px] leading-relaxed text-ink"
              >
                {msg.text}
              </div>
            );
          }

          return (
            <div
              key={msg.id}
              className="ml-3 rounded-row bg-brand px-3.5 py-2.5 text-[13px] leading-relaxed text-primary-foreground"
            >
              {isEditingThis ? (
                <div className="space-y-2">
                  <textarea
                    rows={3}
                    value={editingMsgText}
                    onChange={(e) => setEditingMsgText(e.target.value)}
                    className="w-full rounded-control border border-line/40 bg-surface p-2 text-[14px] text-ink focus:outline-none"
                    autoFocus
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingMsgId(null);
                        setEditingMsgText("");
                      }}
                      className="min-h-[30px] rounded-control bg-surface/20 px-2.5 text-[11px] font-semibold text-primary-foreground"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveEditedMessage(msg.id)}
                      className="min-h-[30px] rounded-control bg-surface px-3 text-[11px] font-semibold text-ink"
                    >
                      Save &amp; Ask
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <p className="whitespace-pre-wrap">{msg.text}</p>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => handleStartEditMessage(msg)}
                      className="min-h-[26px] rounded-full bg-surface/20 px-2.5 text-[11px] font-semibold text-primary-foreground transition hover:bg-surface/30"
                    >
                      Edit
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Text + Voice Input Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (isListening) {
            submitAfterVoiceRef.current = true;
            finishVoiceRecognition();
          } else {
            handleCoachSend();
          }
        }}
        className="mt-3 flex items-end gap-2"
      >
        <button
          type="button"
          onClick={handleToggleVoice}
          className={`min-h-[44px] shrink-0 rounded-control px-3 text-[12px] font-semibold transition ${
            isListening ? "bg-danger text-on-danger" : "bg-brand-soft text-brand-ink"
          }`}
        >
          {isListening ? "Done" : "Voice"}
        </button>
        <Textarea
          ref={coachInputRef}
          rows={1}
          value={coachInput}
          onChange={(e) => {
            voiceBaseTextRef.current = e.target.value;
            committedTranscriptRef.current = "";
            currentTranscriptRef.current = "";
            setCoachInput(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
          aria-label="Message to CGPA assistant"
          placeholder={isListening ? "Speak to edit before Enter..." : "Type or speak..."}
          className="field-sizing-fixed min-h-11 min-w-0 flex-1 resize-none overflow-y-hidden rounded-control border border-edge/50 bg-tint px-3 py-2 text-[16px] leading-6 text-ink transition-[height] duration-180 ease-ui-out motion-reduce:transition-none"
          style={{ maxHeight: COACH_INPUT_MAX_HEIGHT }}
        />
        <button
          type="submit"
          className="min-h-[44px] shrink-0 rounded-control bg-brand px-4 text-[13px] font-semibold text-primary-foreground"
        >
          Send
        </button>
      </form>
    </section>
  );

  if (loading) {
    return (
      <div
        role="status"
        aria-busy="true"
        className="mx-auto min-h-screen max-w-6xl space-y-4 bg-app p-3.5 md:p-6"
      >
        <div className="h-8 w-44 rounded-control bg-surface" />
        <div className="grid grid-cols-3 gap-2">
          <div className="h-11 rounded-control bg-surface" />
          <div className="h-11 rounded-control bg-surface" />
          <div className="h-11 rounded-control bg-surface" />
        </div>
        <div className="h-44 rounded-panel bg-surface" />
        <div className="h-40 rounded-panel bg-surface" />
      </div>
    );
  }

  return (
    <div className="mx-auto min-h-screen max-w-6xl space-y-3.5 overflow-x-clip bg-app p-3 pb-28 text-ink sm:space-y-5 sm:p-6 md:pb-10">
      {/* Header & Single-Row 3-Button Action Bar */}
      <header className="space-y-3 border-b border-line pb-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <span className="text-[11px] font-semibold tracking-wider text-brand-ink uppercase sm:text-[12px]">
              Academic Companion
            </span>
            <h1 className="truncate text-[24px] leading-[1.15] font-bold tracking-[-0.01em] text-ink sm:text-[32px]">
              CGPA &amp; retakes
            </h1>
          </div>

          <span className="shrink-0 rounded-full bg-surface px-3 py-1 text-[12px] font-semibold text-soft tabular-nums">
            {totalCredits} / 130 cr
          </span>
        </div>

        {/* All 3 Controls in One Clean Row on Both Phone & Desktop */}
        <div className="grid grid-cols-3 items-center gap-1.5 sm:gap-2.5">
          <button
            type="button"
            onClick={() => setIsBaselineModalOpen(true)}
            className="flex min-h-[42px] w-full min-w-0 items-center justify-center rounded-control border border-line bg-surface px-2 text-[11px] font-semibold text-ink transition active:scale-[0.97] hover:bg-tint sm:min-h-[44px] sm:px-3 sm:text-[13px]"
          >
            <span className="truncate">Baseline Setup</span>
          </button>

          {/* Shows "Semester" label visually while keeping full semester dropdown functionality */}
          <div className="relative flex min-h-[42px] w-full min-w-0 items-center justify-center rounded-control border border-line bg-surface px-2 focus-within:border-brand sm:min-h-[44px] sm:px-3">
            <span
              aria-hidden="true"
              className="pointer-events-none truncate text-[11px] font-semibold text-ink sm:text-[13px]"
            >
              Semester
            </span>
            <select
              aria-label="Semester"
              value={formatTerm(activeTerm)}
              onChange={(e) => {
                if (e.target.value === "__custom__") {
                  setIsCustomTermModalOpen(true);
                } else {
                  setActiveTerm(e.target.value);
                  attemptForm.setValue("term", e.target.value);
                }
              }}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            >
              {allTerms.map((t) => (
                <option key={t} value={t} className="bg-surface text-ink">
                  {t}
                </option>
              ))}
              <option disabled className="bg-tint text-faint">
                ──────────
              </option>
              <option value="__custom__" className="bg-surface font-semibold text-brand-ink">
                + Add Semester...
              </option>
            </select>
          </div>

          <button
            type="button"
            onClick={openEnrollModal}
            className="flex min-h-[42px] w-full min-w-0 items-center justify-center gap-1 rounded-control bg-brand px-2 text-[11px] font-semibold text-primary-foreground transition active:scale-[0.97] sm:min-h-[44px] sm:px-3 sm:text-[13px]"
          >
            <span aria-hidden>+</span>
            <span className="truncate">Enrol Course</span>
          </button>
        </div>
      </header>

      {/* Segmented Sub-Navigation Tabs */}
      <nav
        aria-label="CGPA views"
        className="grid grid-cols-2 gap-1.5 rounded-panel bg-surface p-1.5"
      >
        <button
          type="button"
          onClick={() => setActiveTab("overview")}
          className={`min-h-[40px] rounded-control px-3 text-[13px] font-semibold transition active:scale-[0.97] sm:min-h-[44px] sm:text-[14px] ${
            activeTab === "overview"
              ? "bg-brand-soft text-brand-ink"
              : "text-soft hover:bg-tint hover:text-ink"
          }`}
        >
          Overview
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("retake_lab")}
          className={`min-h-[40px] rounded-control px-3 text-[13px] font-semibold transition active:scale-[0.97] sm:min-h-[44px] sm:text-[14px] ${
            activeTab === "retake_lab"
              ? "bg-brand-soft text-brand-ink"
              : "text-soft hover:bg-tint hover:text-ink"
          }`}
        >
          Retake ROI Lab
        </button>
      </nav>

      {/* TAB 1: OVERVIEW & DASHBOARD */}
      {activeTab === "overview" && (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12 lg:gap-5">
          {/* Left Column (8/12 on desktop) */}
          <div className="min-w-0 space-y-4 lg:col-span-8 lg:space-y-5">
            {/* Cumulative CGPA & Waiver Gap Summary Card */}
            <section className="overflow-hidden rounded-panel bg-surface p-4 md:rounded-[24px] md:p-6">
              <div className="grid grid-cols-3 items-center gap-2 sm:gap-4">
                <div className="min-w-0">
                  <span className="block truncate text-[10px] font-semibold tracking-wider text-faint uppercase sm:text-[12px]">
                    Cumulative CGPA
                  </span>
                  <div className="mt-1 flex items-baseline gap-1">
                    <span className="text-[28px] leading-none font-bold tracking-[-0.02em] text-ink tabular-nums sm:text-[40px]">
                      {currentCgpa.toFixed(2)}
                    </span>
                    <span className="text-[11px] font-medium text-faint tabular-nums sm:text-[13px]">
                      / 4.00
                    </span>
                  </div>
                </div>

                <div className="min-w-0 space-y-0.5 border-l border-line pl-2.5 sm:space-y-1 sm:pl-4">
                  <span className="block truncate text-[10px] font-medium text-faint sm:text-[12px]">
                    Completed
                  </span>
                  <span className="block truncate text-[13px] font-semibold text-ink tabular-nums sm:text-[15px]">
                    {totalCredits} credits
                  </span>
                  <span className="block truncate text-[10px] text-soft tabular-nums sm:text-[12px]">
                    {profile.prior_credits || 0} base +{" "}
                    {Math.max(0, totalCredits - (profile.prior_credits || 0))} graded
                  </span>
                </div>

                <div className="min-w-0 space-y-0.5 border-l border-line pl-2.5 sm:space-y-1 sm:pl-4">
                  <span className="block truncate text-[10px] font-medium text-faint sm:text-[12px]">
                    {formatTerm(activeTerm)} Load
                  </span>
                  <span className="block truncate text-[13px] font-semibold text-ink tabular-nums sm:text-[15px]">
                    {enrolledCreditsCount} credits
                  </span>
                  <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-track">
                    <div
                      className="h-full rounded-full bg-brand transition-all duration-500"
                      style={{ width: `${Math.min((totalCredits / 130) * 100, 100)}%` }}
                    />
                  </div>
                </div>
              </div>

              <div className="mt-3.5 flex items-center justify-between gap-2 rounded-row bg-tint px-3 py-2.5 sm:mt-4 sm:px-4 sm:py-3">
                <span className="min-w-0 truncate text-[11px] font-medium text-soft sm:text-[13px]">
                  {currentCgpa >= 3.5
                    ? "Waiver threshold (3.50) active"
                    : `Waiver gap: ${(3.5 - currentCgpa).toFixed(2)} pts to 3.50`}
                </span>
                <span
                  className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold sm:px-3 sm:py-1 sm:text-[12px] ${
                    currentCgpa >= 3.5 ? "bg-brand-soft text-brand-ink" : "bg-surface text-faint"
                  }`}
                >
                  {currentCgpa >= 3.5 ? "Eligible" : "Below 3.50"}
                </span>
              </div>
            </section>

            {/* Current Semester Enrolled Courses */}
            <section className="overflow-hidden rounded-panel bg-surface p-4 md:rounded-[24px] md:p-6">
              <div className="flex items-center justify-between gap-2 border-b border-line pb-3">
                <div className="min-w-0">
                  <h2 className="truncate text-[16px] leading-[1.3] font-semibold text-ink sm:text-[18px]">
                    Enrolled Courses
                  </h2>
                  <p className="text-[12px] text-faint tabular-nums sm:text-[13px]">
                    {formatTerm(activeTerm)} &middot; {enrolledCreditsCount} credits
                  </p>
                </div>
                <button
                  type="button"
                  onClick={openEnrollModal}
                  className="min-h-[38px] shrink-0 whitespace-nowrap rounded-control bg-brand-soft px-3 text-[12px] font-semibold text-brand-ink transition active:scale-[0.97] sm:min-h-[40px] sm:px-3.5 sm:text-[13px]"
                >
                  + Add course
                </button>
              </div>

              {activeTermCourses.length === 0 ? (
                <div className="py-6 text-center text-[12px] text-faint sm:py-8 sm:text-[13px]">
                  No enrolled courses for{" "}
                  <strong className="text-ink">{formatTerm(activeTerm)}</strong>.
                </div>
              ) : (
                <div className="mt-3 grid grid-cols-1 gap-3 sm:mt-4 sm:grid-cols-2 lg:grid-cols-3">
                  {activeTermCourses.map((c) => (
                    <div
                      key={c.id}
                      className="flex flex-col justify-between rounded-row bg-tint p-3.5 sm:p-4"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[14px] font-semibold text-ink tabular-nums sm:text-[15px]">
                            {c.code} &middot; Sec {c.section}
                          </span>
                          <span className="rounded-full bg-surface px-2.5 py-0.5 text-[11px] font-semibold text-soft tabular-nums sm:text-[12px]">
                            {c.credits} cr
                          </span>
                        </div>
                        <h3 className="mt-1 line-clamp-1 text-[12px] font-medium text-soft sm:text-[13px]">
                          {c.title}
                        </h3>
                        <div className="mt-2 space-y-1 text-[11px] text-faint sm:mt-2.5 sm:text-[12px]">
                          <div>Faculty: {c.faculty}</div>
                          {c.schedule ? <div className="tabular-nums">{c.schedule}</div> : null}
                          {c.room ? <div>Room: {c.room}</div> : null}
                        </div>
                      </div>

                      <div className="mt-3 flex justify-end border-t border-line pt-2">
                        <button
                          type="button"
                          onClick={() => handleDropCourse(c.id)}
                          className="min-h-[36px] px-2 text-[12px] font-semibold text-danger transition active:scale-[0.97]"
                        >
                          Drop course
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* CGPA Progression Chart */}
            <section className="overflow-hidden rounded-panel bg-surface p-4 md:rounded-[24px] md:p-6">
              <h2 className="text-[16px] leading-[1.3] font-semibold text-ink sm:text-[18px]">
                CGPA progression
              </h2>

              {semesterProgression.length === 0 ? (
                <div className="mt-3 rounded-row bg-tint p-3.5 text-[12px] text-soft sm:p-4 sm:text-[13px]">
                  <p>Add completed term attempts below to plot your semester GPA progression.</p>
                  {profile.prior_credits > 0 && (
                    <p className="mt-2 font-semibold text-brand-ink tabular-nums">
                      Baseline: {profile.prior_cgpa.toFixed(2)} CGPA ({profile.prior_credits}{" "}
                      credits)
                    </p>
                  )}
                </div>
              ) : (
                <div className="mt-3 w-full overflow-x-auto rounded-row bg-tint p-3 sm:p-4">
                  <svg viewBox="0 0 540 140" className="h-32 w-full sm:h-36">
                    <line
                      x1="20"
                      y1="30"
                      x2="520"
                      y2="30"
                      stroke="var(--line)"
                      strokeDasharray="4"
                    />
                    <line
                      x1="20"
                      y1="70"
                      x2="520"
                      y2="70"
                      stroke="var(--line)"
                      strokeDasharray="4"
                    />
                    <line
                      x1="20"
                      y1="110"
                      x2="520"
                      y2="110"
                      stroke="var(--line)"
                      strokeDasharray="4"
                    />

                    {semesterProgression.length > 1 && (
                      <polyline
                        fill="none"
                        stroke="var(--brand)"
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
                          fill="var(--surface)"
                          stroke="var(--brand)"
                          strokeWidth="3"
                        />
                        <text
                          x={pt.x}
                          y={pt.y - 10}
                          fill="var(--ink)"
                          fontSize="10"
                          textAnchor="middle"
                          fontWeight="bold"
                        >
                          {pt.gpa}
                        </text>
                        <text x={pt.x} y="135" fill="var(--faint)" fontSize="9" textAnchor="middle">
                          {pt.sem}
                        </text>
                      </g>
                    ))}
                  </svg>
                </div>
              )}
            </section>

            {/* Academic Attempt History */}
            <section className="overflow-hidden rounded-panel bg-surface p-4 md:rounded-[24px] md:p-6">
              <div className="flex flex-col gap-2.5 border-b border-line pb-3 sm:flex-row sm:items-center sm:justify-between sm:pb-3.5">
                <h2 className="text-[16px] leading-[1.3] font-semibold text-ink sm:text-[18px]">
                  Academic attempt history
                </h2>
                <div className="flex w-full items-center gap-2 sm:w-auto">
                  <input
                    type="text"
                    placeholder="Filter..."
                    value={searchFilter}
                    onChange={(e) => setSearchFilter(e.target.value)}
                    className="min-h-[40px] min-w-0 flex-1 rounded-control border border-edge/40 bg-tint px-3 text-[14px] text-ink focus:border-brand focus:outline-none sm:w-36 sm:flex-initial"
                  />
                  <button
                    type="button"
                    onClick={() => setIsModalOpen(true)}
                    className="min-h-[40px] shrink-0 whitespace-nowrap rounded-control bg-brand-soft px-3 text-[12px] font-semibold text-brand-ink transition active:scale-[0.97] sm:px-3.5 sm:text-[13px]"
                  >
                    + Add attempt
                  </button>
                </div>
              </div>

              {filteredAttempts.length === 0 ? (
                <div className="py-6 text-center text-[12px] text-faint sm:py-8 sm:text-[13px]">
                  No course attempts recorded yet.
                </div>
              ) : (
                <>
                  <ul className="mt-3 divide-y divide-line md:hidden">
                    {filteredAttempts.map((item) => (
                      <li key={item.id} className="flex items-center justify-between gap-3 py-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[14px] font-semibold text-ink">
                              {item.course_code}
                            </span>
                            <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-[11px] font-semibold text-brand-ink tabular-nums">
                              {item.grade}
                            </span>
                            <span className="rounded-full bg-tint px-2.5 py-0.5 text-[11px] font-medium text-soft">
                              {item.retake_status}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-[12px] text-soft">
                            {item.course_title}
                          </p>
                          <p className="mt-0.5 text-[11px] text-faint">
                            {formatTerm(item.term)} &middot; Faculty: {item.faculty}
                          </p>
                        </div>
                        <button
                          type="button"
                          aria-label={`Delete ${item.course_code}`}
                          onClick={() => handleDeleteAttempt(item.id)}
                          className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-control text-faint transition hover:bg-danger-soft hover:text-danger"
                        >
                          &times;
                        </button>
                      </li>
                    ))}
                  </ul>

                  <div className="mt-4 hidden overflow-x-auto md:block">
                    <table className="w-full text-left text-[13px]">
                      <thead>
                        <tr className="border-b border-line text-[12px] font-semibold text-faint uppercase">
                          <th className="pb-3">Course</th>
                          <th className="pb-3">Term</th>
                          <th className="pb-3">Grade</th>
                          <th className="pb-3">Faculty</th>
                          <th className="pb-3">Retake status</th>
                          <th className="pb-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {filteredAttempts.map((item) => (
                          <tr key={item.id} className="transition hover:bg-tint">
                            <td className="py-3 font-semibold text-ink">
                              {item.course_code}
                              <span className="block text-[12px] font-normal text-soft">
                                {item.course_title}
                              </span>
                            </td>
                            <td className="py-3 text-soft">{formatTerm(item.term)}</td>
                            <td className="py-3">
                              <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-[12px] font-semibold text-brand-ink tabular-nums">
                                {item.grade}
                              </span>
                            </td>
                            <td className="py-3 font-medium text-soft">{item.faculty}</td>
                            <td className="py-3">
                              <span className="rounded-full bg-tint px-2.5 py-1 text-[12px] font-medium text-soft">
                                {item.retake_status}
                              </span>
                            </td>
                            <td className="py-3 text-right">
                              <button
                                type="button"
                                aria-label={`Delete ${item.course_code}`}
                                onClick={() => handleDeleteAttempt(item.id)}
                                className="rounded-control px-2.5 py-1 text-[13px] font-semibold text-faint transition hover:bg-danger-soft hover:text-danger"
                              >
                                Remove
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>
          </div>

          {/* Right Column (4/12 on desktop): What-If Simulator + Recommended Retakes + Voice/Text Chat */}
          <div className="min-w-0 space-y-4 lg:col-span-4 lg:space-y-5">
            {/* What-If Simulator */}
            <section className="overflow-hidden rounded-panel bg-surface p-4 md:rounded-[24px] md:p-6">
              <span className="text-[11px] font-semibold tracking-wider text-faint uppercase sm:text-[12px]">
                What-if simulator
              </span>
              <h2 className="mt-0.5 text-[16px] leading-[1.3] font-semibold text-ink sm:text-[18px]">
                Set your next target
              </h2>

              <div className="mt-3 rounded-row bg-tint p-3.5 sm:mt-4 sm:p-4">
                <div className="flex items-center justify-between gap-2.5">
                  <div className="relative flex h-12 w-12 shrink-0 items-center justify-center sm:h-14 sm:w-14">
                    <svg className="h-full w-full -rotate-90" viewBox="0 0 36 36">
                      <circle
                        cx="18"
                        cy="18"
                        r="14"
                        fill="none"
                        stroke="var(--line)"
                        strokeWidth="3"
                      />
                      <circle
                        cx="18"
                        cy="18"
                        r="14"
                        fill="none"
                        stroke="var(--brand)"
                        strokeWidth="3"
                        strokeDasharray={`${gaugePercent}, 100`}
                        strokeLinecap="round"
                      />
                    </svg>
                    <span className="absolute text-[11px] font-semibold text-brand-ink tabular-nums sm:text-[12px]">
                      {Math.round(gaugePercent)}%
                    </span>
                  </div>

                  <form
                    className="min-w-0 text-right"
                    noValidate
                    onSubmit={(event) => {
                      event.preventDefault();
                    }}
                  >
                    <Field data-invalid={Boolean(targetForm.formState.errors.targetCgpa)}>
                      <FieldLabel
                        htmlFor="target-cgpa-input"
                        className="mb-1 block text-[11px] font-medium text-soft sm:text-[12px]"
                      >
                        Target CGPA (2.00 – 4.00)
                      </FieldLabel>
                      <Input
                        {...targetForm.register("targetCgpa", { valueAsNumber: true })}
                        id="target-cgpa-input"
                        type="text"
                        inputMode="decimal"
                        value={targetInputVal}
                        aria-invalid={Boolean(targetForm.formState.errors.targetCgpa)}
                        onChange={handleManualTargetChange}
                        onBlur={handleManualTargetBlur}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.currentTarget.blur();
                        }}
                        placeholder="3.50"
                        className="min-h-[44px] w-24 rounded-control border border-edge/50 bg-surface px-3 text-right text-[16px] font-semibold text-ink tabular-nums focus:border-brand focus:outline-none"
                      />
                      <FieldError errors={[targetForm.formState.errors.targetCgpa]} />
                    </Field>
                  </form>
                </div>

                <input
                  aria-label="Target CGPA slider"
                  type="range"
                  min="2.00"
                  max="4.00"
                  step="0.01"
                  value={targetCgpa}
                  onChange={(e) => handleSliderTargetChange(parseFloat(e.target.value))}
                  className="mt-3.5 w-full cursor-pointer accent-brand sm:mt-4"
                />

                <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5 border-t border-line pt-2.5 sm:pt-3">
                  <span className="text-[11px] font-medium text-faint sm:text-[12px]">
                    Presets:
                  </span>
                  <div className="flex flex-wrap items-center gap-1 sm:gap-1.5">
                    {TARGET_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => handleUpdateTarget(preset)}
                        className={`min-h-[32px] rounded-control px-2.5 text-[11px] font-semibold tabular-nums transition sm:text-[12px] ${
                          Math.abs(targetCgpa - preset) < 0.01
                            ? "bg-brand text-primary-foreground"
                            : "bg-surface text-soft hover:bg-brand-soft hover:text-brand-ink"
                        }`}
                      >
                        {preset.toFixed(2)}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="mt-3.5 rounded-row bg-brand-soft p-3 sm:mt-4 sm:p-3.5">
                <span className="block text-[12px] font-semibold text-brand-ink tabular-nums sm:text-[13px]">
                  {requiredGpaNum > 0
                    ? `${requiredGpaNum.toFixed(2)} GPA needed across ${enrolledCreditsCount || 9} credits`
                    : "Target status"}
                </span>
                <p className="mt-1 text-[11px] text-soft sm:text-[12px]">{requiredGpaSubtext}</p>
              </div>

              <div className="mt-4 border-t border-line pt-3.5 sm:mt-5 sm:pt-4">
                <span className="text-[11px] font-semibold tracking-wider text-faint uppercase sm:text-[12px]">
                  Target grade per course
                </span>
                <p className="mt-1 text-[11px] text-soft sm:text-[12px]">
                  {isAchievable
                    ? `Minimum grade needed in each course to reach ${targetCgpa.toFixed(2)}:`
                    : `Target ${targetCgpa.toFixed(2)} exceeds max possible (${maxPossibleCgpa.toFixed(2)}) in ${enrolledCreditsCount} credits:`}
                </p>

                {courseGradePlan.length === 0 ? (
                  <p className="py-3 text-center text-[11px] text-faint sm:py-4 sm:text-[12px]">
                    Enrol courses for {formatTerm(activeTerm)} to see grade targets.
                  </p>
                ) : (
                  <div className="mt-2.5 divide-y divide-line text-[12px] sm:mt-3 sm:text-[13px]">
                    {courseGradePlan.map((c) => (
                      <div
                        key={c.code}
                        className="flex items-center justify-between py-2 sm:py-2.5"
                      >
                        <span className="font-semibold text-ink">{c.code}</span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold sm:text-[12px] ${c.badgeTone}`}
                        >
                          {c.minGrade}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* Recommended Retakes */}
            <section className="overflow-hidden rounded-panel bg-surface p-4 md:rounded-[24px] md:p-6">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="text-[11px] font-semibold tracking-wider text-faint uppercase sm:text-[12px]">
                    Priority planner
                  </span>
                  <h2 className="mt-0.5 text-[16px] leading-[1.3] font-semibold text-ink sm:text-[18px]">
                    Recommended retakes
                  </h2>
                </div>
                {bestRetakeCandidate && (
                  <button
                    type="button"
                    onClick={handleSimulateBestRetake}
                    className="min-h-[36px] shrink-0 rounded-control bg-brand-soft px-2.5 text-[11px] font-semibold text-brand-ink transition active:scale-[0.97]"
                  >
                    Simulate best
                  </button>
                )}
              </div>

              {recommendedRetakes.length === 0 ? (
                <p className="py-3 text-[12px] text-faint sm:py-4 sm:text-[13px]">
                  No low-grade courses currently eligible for retake.
                </p>
              ) : (
                <div className="mt-3 space-y-2">
                  {recommendedRetakes.slice(0, 3).map((r) => (
                    <div
                      key={r.id}
                      className="flex items-center justify-between gap-2 rounded-row bg-tint p-2.5 text-[12px] sm:p-3 sm:text-[13px]"
                    >
                      <div className="min-w-0">
                        <span className="font-semibold text-ink">{r.course_code}</span>
                        <span className="ml-1.5 text-[11px] text-soft sm:ml-2 sm:text-[12px]">
                          Grade: {r.grade}
                        </span>
                      </div>
                      <span className="shrink-0 rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-semibold text-brand-ink sm:px-2.5 sm:text-[12px]">
                        {r.retake_status}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-line pt-3 sm:mt-4">
                <div className="min-w-0">
                  <span className="block text-[12px] font-semibold text-ink sm:text-[13px]">
                    Potential CGPA boost
                  </span>
                  <span className="text-[11px] text-faint sm:text-[12px]">
                    If low grades retaken with A
                  </span>
                </div>
                <span className="shrink-0 text-[18px] font-bold text-brand-ink tabular-nums sm:text-[22px]">
                  {potentialBoost}
                </span>
              </div>
            </section>

            {/* Visible Voice + Text Chat Box */}
            {renderVoiceTextChatBox()}
          </div>
        </div>
      )}

      {/* TAB 2: RETAKE ROI LAB */}
      {activeTab === "retake_lab" && (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12 lg:gap-5">
          <div className="min-w-0 space-y-4 lg:col-span-8 lg:space-y-5">
            {/* Top ROI Summary Card */}
            <section className="overflow-hidden rounded-panel bg-surface p-4 md:rounded-[24px] md:p-6">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-center sm:gap-4">
                <div className="min-w-0">
                  <span className="block text-[11px] font-semibold tracking-wider text-faint uppercase sm:text-[12px]">
                    Best projected CGPA
                  </span>
                  <div className="mt-1 flex items-baseline gap-1.5">
                    <span className="text-[32px] leading-none font-bold tracking-[-0.02em] text-ink tabular-nums sm:text-[40px]">
                      {totalCredits > 0 ? comparisonSummary.bestProjected.toFixed(2) : "0.00"}
                    </span>
                    <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-semibold text-brand-ink tabular-nums sm:px-2.5 sm:text-[12px]">
                      +{comparisonSummary.bestGain.toFixed(2)}
                    </span>
                  </div>
                </div>

                <div className="min-w-0 space-y-1 border-t border-line pt-2.5 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-4">
                  <span className="block text-[12px] font-semibold text-ink tabular-nums sm:text-[13px]">
                    Current: {currentCgpa.toFixed(2)} ({totalCredits} cr)
                  </span>
                  <span className="block text-[11px] text-soft sm:text-[12px]">
                    Saved scenarios: {comparisonSummary.totalSaved}
                  </span>
                </div>

                <div className="min-w-0 space-y-1 border-t border-line pt-2.5 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-4">
                  <span className="block text-[12px] font-semibold text-ink tabular-nums sm:text-[13px]">
                    Retake wins: {comparisonSummary.retakeWins}
                  </span>
                  <span className="block text-[11px] text-soft tabular-nums sm:text-[12px]">
                    New course wins: {comparisonSummary.newCourseWins}
                  </span>
                </div>
              </div>

              <div className="mt-3.5 flex items-center justify-between gap-2 rounded-row bg-tint px-3 py-2.5 sm:mt-4 sm:px-4 sm:py-3">
                <span className="text-[12px] font-medium text-soft sm:text-[13px]">
                  {comparisonSummary.unlocksWaiver
                    ? "Best saved scenario unlocks the 3.50 waiver threshold."
                    : comparisonSummary.bestProjected >= 3.5
                      ? "Projected CGPA stays at or above 3.50."
                      : `Need +${(3.5 - comparisonSummary.bestProjected).toFixed(2)} more to reach 3.50.`}
                </span>
                <span
                  className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold sm:px-3 sm:py-1 sm:text-[12px] ${
                    comparisonSummary.bestProjected >= 3.5
                      ? "bg-brand-soft text-brand-ink"
                      : "bg-surface text-faint"
                  }`}
                >
                  {comparisonSummary.bestProjected >= 3.5 ? "Eligible" : "Below 3.50"}
                </span>
              </div>
            </section>

            {/* Decision Comparator */}
            <section className="overflow-hidden rounded-panel bg-surface p-4 md:rounded-[24px] md:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3 sm:pb-3.5">
                <div className="min-w-0">
                  <span className="text-[11px] font-semibold tracking-wider text-faint uppercase sm:text-[12px]">
                    Decision comparator
                  </span>
                  <h2 className="mt-0.5 text-[16px] leading-[1.3] font-semibold text-ink sm:text-[18px]">
                    Retake vs. New Course
                  </h2>
                </div>
                <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-[11px] font-semibold text-brand-ink sm:px-3 sm:py-1 sm:text-[12px]">
                  Retake below B+ only
                </span>
              </div>

              {eligibleAttemptsFromDb.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-1.5 sm:gap-2">
                  <span className="text-[11px] font-medium text-soft sm:text-[12px]">
                    Quick fill Option A:
                  </span>
                  {eligibleAttemptsFromDb.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => handleQuickFillCmpAttempt(a)}
                      className="min-h-[36px] rounded-full bg-tint px-3 text-[11px] font-semibold text-ink transition hover:bg-brand-soft hover:text-brand-ink sm:text-[12px]"
                    >
                      {a.course_code} ({a.grade})
                    </button>
                  ))}
                </div>
              )}

              <form
                onSubmit={handleSaveComparison}
                noValidate
                className="mt-3.5 space-y-3.5 sm:mt-4 sm:space-y-4"
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4">
                  {/* Option A */}
                  <div
                    className={`min-w-0 space-y-2.5 rounded-row p-3.5 sm:space-y-3 sm:p-4 ${
                      liveComparison.isReady && liveComparison.winner === "Retake"
                        ? "bg-brand-soft/50 ring-1 ring-brand"
                        : "bg-tint"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[11px] font-semibold tracking-wider text-brand-ink uppercase sm:text-[12px]">
                        Option A &middot; Retake
                      </span>
                      {liveComparison.isReady && liveComparison.winner === "Retake" && (
                        <span className="rounded-full bg-brand px-2.5 py-0.5 text-[11px] font-semibold text-primary-foreground">
                          Higher ROI
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div className="min-w-0">
                        <FieldLabel
                          htmlFor="compare-retake-code"
                          className="block text-[11px] font-medium text-soft sm:text-[12px]"
                        >
                          Course code
                        </FieldLabel>
                        <Input
                          id="compare-retake-code"
                          type="text"
                          placeholder="ENG103"
                          aria-invalid={Boolean(comparisonForm.formState.errors.retakeCourseCode)}
                          className="mt-1 min-h-[44px] w-full rounded-control border border-edge/40 bg-surface px-3 text-[16px] font-semibold text-ink uppercase focus:border-brand focus:outline-none"
                          {...comparisonForm.register("retakeCourseCode")}
                        />
                        <FieldError errors={[comparisonForm.formState.errors.retakeCourseCode]} />
                      </div>
                      <div className="min-w-0">
                        <FieldLabel
                          htmlFor="compare-retake-credits"
                          className="block text-[11px] font-medium text-soft sm:text-[12px]"
                        >
                          Credits
                        </FieldLabel>
                        <Input
                          id="compare-retake-credits"
                          type="text"
                          inputMode="numeric"
                          placeholder="3"
                          aria-invalid={Boolean(comparisonForm.formState.errors.retakeCredits)}
                          className="mt-1 min-h-[44px] w-full rounded-control border border-edge/40 bg-surface px-3 text-[16px] font-semibold text-ink tabular-nums focus:border-brand focus:outline-none"
                          {...comparisonForm.register("retakeCredits", { valueAsNumber: true })}
                        />
                        <FieldError errors={[comparisonForm.formState.errors.retakeCredits]} />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div className="min-w-0">
                        <FieldLabel
                          htmlFor="compare-retake-current-grade"
                          className="block text-[11px] font-medium text-soft sm:text-[12px]"
                        >
                          Current grade
                        </FieldLabel>
                        <Controller
                          control={comparisonForm.control}
                          name="retakeCurrentGrade"
                          render={({ field }) => (
                            <Select
                              value={field.value ?? null}
                              onValueChange={(value) => {
                                if (value !== null) {
                                  field.onChange(value);
                                  comparisonForm.resetField("retakeTargetGrade");
                                }
                              }}
                            >
                              <SelectTrigger
                                id="compare-retake-current-grade"
                                aria-invalid={Boolean(
                                  comparisonForm.formState.errors.retakeCurrentGrade,
                                )}
                                className="mt-1 min-h-[44px] w-full px-2.5 text-[15px] font-semibold"
                              >
                                <SelectValue placeholder="Select" />
                              </SelectTrigger>
                              <SelectContent>
                                {RETAKE_ELIGIBLE_GRADES.map((g) => (
                                  <SelectItem key={g} value={g}>
                                    {g} ({gradePoints(g)?.toFixed(1)})
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          )}
                        />
                        <FieldError errors={[comparisonForm.formState.errors.retakeCurrentGrade]} />
                      </div>
                      <div className="min-w-0">
                        <FieldLabel
                          htmlFor="compare-retake-target-grade"
                          className="block text-[11px] font-medium text-soft sm:text-[12px]"
                        >
                          Target grade
                        </FieldLabel>
                        <Controller
                          control={comparisonForm.control}
                          name="retakeTargetGrade"
                          render={({ field }) => (
                            <Select
                              value={field.value ?? null}
                              disabled={!cmpRetakeCurrentGrade}
                              onValueChange={(value) => {
                                if (value !== null) field.onChange(value);
                              }}
                            >
                              <SelectTrigger
                                id="compare-retake-target-grade"
                                aria-invalid={Boolean(
                                  comparisonForm.formState.errors.retakeTargetGrade,
                                )}
                                className="mt-1 min-h-[44px] w-full px-2.5 text-[15px] font-semibold"
                              >
                                <SelectValue placeholder="Select" />
                              </SelectTrigger>
                              <SelectContent>
                                {Object.keys(NSU_SCALE.points)
                                  .filter(
                                    (g) =>
                                      !cmpRetakeCurrentGrade ||
                                      (gradePoints(g) ?? -1) >
                                        (gradePoints(cmpRetakeCurrentGrade) ??
                                          Number.POSITIVE_INFINITY),
                                  )
                                  .map((g) => (
                                    <SelectItem key={g} value={g}>
                                      {g} ({gradePoints(g)?.toFixed(1)})
                                    </SelectItem>
                                  ))}
                              </SelectContent>
                            </Select>
                          )}
                        />
                        <FieldError errors={[comparisonForm.formState.errors.retakeTargetGrade]} />
                      </div>
                    </div>

                    <div className="flex items-end justify-between border-t border-line pt-2.5 sm:pt-3">
                      <div>
                        <span className="block text-[11px] font-medium text-faint sm:text-[12px]">
                          Projected
                        </span>
                        <span className="text-[18px] font-bold text-ink tabular-nums sm:text-[22px]">
                          {liveComparison.isReady ? liveComparison.retakeProjected.toFixed(3) : "–"}
                        </span>
                      </div>
                      <span className="text-[12px] font-semibold text-brand-ink tabular-nums sm:text-[13px]">
                        {liveComparison.isReady
                          ? `+${liveComparison.retakeGain.toFixed(3)} lift`
                          : "Waiting"}
                      </span>
                    </div>
                  </div>

                  {/* Option B */}
                  <div
                    className={`min-w-0 space-y-2.5 rounded-row p-3.5 sm:space-y-3 sm:p-4 ${
                      liveComparison.isReady && liveComparison.winner === "New Course"
                        ? "bg-brand-soft/50 ring-1 ring-brand"
                        : "bg-tint"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[11px] font-semibold tracking-wider text-soft uppercase sm:text-[12px]">
                        Option B &middot; New Course
                      </span>
                      {liveComparison.isReady && liveComparison.winner === "New Course" && (
                        <span className="rounded-full bg-brand px-2.5 py-0.5 text-[11px] font-semibold text-primary-foreground">
                          Higher ROI
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div className="min-w-0">
                        <FieldLabel
                          htmlFor="compare-new-course-code"
                          className="block text-[11px] font-medium text-soft sm:text-[12px]"
                        >
                          Course code
                        </FieldLabel>
                        <Input
                          id="compare-new-course-code"
                          type="text"
                          placeholder="CSE445"
                          aria-invalid={Boolean(comparisonForm.formState.errors.newCourseCode)}
                          className="mt-1 min-h-[44px] w-full rounded-control border border-edge/40 bg-surface px-3 text-[16px] font-semibold text-ink uppercase focus:border-brand focus:outline-none"
                          {...comparisonForm.register("newCourseCode")}
                        />
                        <FieldError errors={[comparisonForm.formState.errors.newCourseCode]} />
                      </div>
                      <div className="min-w-0">
                        <FieldLabel
                          htmlFor="compare-new-credits"
                          className="block text-[11px] font-medium text-soft sm:text-[12px]"
                        >
                          Credits
                        </FieldLabel>
                        <Input
                          id="compare-new-credits"
                          type="text"
                          inputMode="numeric"
                          placeholder="3"
                          aria-invalid={Boolean(comparisonForm.formState.errors.newCredits)}
                          className="mt-1 min-h-[44px] w-full rounded-control border border-edge/40 bg-surface px-3 text-[16px] font-semibold text-ink tabular-nums focus:border-brand focus:outline-none"
                          {...comparisonForm.register("newCredits", { valueAsNumber: true })}
                        />
                        <FieldError errors={[comparisonForm.formState.errors.newCredits]} />
                      </div>
                    </div>

                    <div className="min-w-0">
                      <FieldLabel
                        htmlFor="compare-new-expected-grade"
                        className="block text-[11px] font-medium text-soft sm:text-[12px]"
                      >
                        Expected grade
                      </FieldLabel>
                      <Controller
                        control={comparisonForm.control}
                        name="newExpectedGrade"
                        render={({ field }) => (
                          <Select
                            value={field.value ?? null}
                            onValueChange={(value) => {
                              if (value !== null) field.onChange(value);
                            }}
                          >
                            <SelectTrigger
                              id="compare-new-expected-grade"
                              aria-invalid={Boolean(
                                comparisonForm.formState.errors.newExpectedGrade,
                              )}
                              className="mt-1 min-h-[44px] w-full px-2.5 text-[15px] font-semibold"
                            >
                              <SelectValue placeholder="Select expected grade" />
                            </SelectTrigger>
                            <SelectContent>
                              {Object.keys(NSU_SCALE.points).map((g) => (
                                <SelectItem key={g} value={g}>
                                  {g} ({gradePoints(g)?.toFixed(1)})
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                      />
                      <FieldError errors={[comparisonForm.formState.errors.newExpectedGrade]} />
                    </div>

                    <div className="flex items-end justify-between border-t border-line pt-2.5 sm:pt-3">
                      <div>
                        <span className="block text-[11px] font-medium text-faint sm:text-[12px]">
                          Projected
                        </span>
                        <span className="text-[18px] font-bold text-ink tabular-nums sm:text-[22px]">
                          {liveComparison.isReady
                            ? liveComparison.newCourseProjected.toFixed(3)
                            : "–"}
                        </span>
                      </div>
                      <span
                        className={`text-[12px] font-semibold tabular-nums sm:text-[13px] ${
                          !liveComparison.isReady
                            ? "text-faint"
                            : liveComparison.newCourseGain >= 0
                              ? "text-ink"
                              : "text-danger"
                        }`}
                      >
                        {liveComparison.isReady
                          ? `${liveComparison.newCourseGain >= 0 ? "+" : ""}${liveComparison.newCourseGain.toFixed(3)} lift`
                          : "Waiting"}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Live Verdict + Save Button */}
                <div className="flex flex-col justify-between gap-2.5 rounded-row bg-tint p-3.5 sm:flex-row sm:items-center sm:gap-3 sm:p-4">
                  <p className="min-w-0 text-[12px] leading-relaxed text-soft sm:text-[13px]">
                    <strong className="font-semibold text-ink">Verdict: </strong>
                    {!liveComparison.isReady
                      ? "Fill in both Option A and Option B to compute the winner."
                      : liveComparison.winner === "Retake"
                        ? `Retaking ${cmpRetakeCode.trim().toUpperCase() || "Option A"} beats ${cmpNewCode.trim().toUpperCase() || "Option B"} by +${liveComparison.diff.toFixed(3)} CGPA${liveComparison.multiplier ? ` (${liveComparison.multiplier}x impact)` : ""}.`
                        : liveComparison.winner === "New Course"
                          ? `Taking ${cmpNewCode.trim().toUpperCase() || "Option B"} beats retaking by +${liveComparison.diff.toFixed(3)} CGPA.`
                          : "Both options yield the exact same CGPA impact."}
                  </p>

                  <Button
                    type="submit"
                    className="min-h-[44px] w-full shrink-0 whitespace-nowrap rounded-control bg-brand px-4 text-[13px] font-semibold text-primary-foreground transition active:scale-[0.97] sm:w-auto sm:text-[14px]"
                  >
                    + Save comparison
                  </Button>
                </div>
              </form>
            </section>
          </div>

          {/* Right Column (4/12 on desktop): Saved Comparisons + Grading & Retake Rules + Voice/Text Chat */}
          <div className="min-w-0 space-y-4 lg:col-span-4 lg:space-y-5">
            <section className="overflow-hidden rounded-panel bg-surface p-4 md:rounded-[24px] md:p-6">
              <span className="text-[11px] font-semibold tracking-wider text-faint uppercase sm:text-[12px]">
                Saved history ({retakeComparisons.length})
              </span>
              <h2 className="mt-0.5 text-[16px] leading-[1.3] font-semibold text-ink sm:text-[18px]">
                Saved comparisons
              </h2>

              {retakeComparisons.length === 0 ? (
                <p className="mt-3 rounded-row bg-tint p-3.5 text-center text-[12px] text-faint sm:p-4 sm:text-[13px]">
                  No comparisons saved yet.
                </p>
              ) : (
                <div className="mt-3 space-y-2.5">
                  {retakeComparisons.map((cmp) => (
                    <div
                      key={cmp.id}
                      className="flex items-start justify-between gap-2 rounded-row bg-tint p-3 sm:p-3.5"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[13px] font-semibold text-ink sm:text-[14px]">
                            {cmp.retake_course_code} vs {cmp.new_course_code}
                          </span>
                          <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-semibold text-brand-ink sm:px-2.5 sm:text-[12px]">
                            {cmp.winner}
                          </span>
                        </div>
                        <p className="text-[11px] text-soft sm:text-[12px]">
                          Retake: {cmp.retake_current_grade} &rarr; {cmp.retake_target_grade} | New:{" "}
                          {cmp.new_expected_grade}
                        </p>
                        <p className="text-[11px] font-semibold text-brand-ink tabular-nums sm:text-[12px]">
                          +{Number(cmp.retake_gain).toFixed(3)} vs{" "}
                          {Number(cmp.new_course_gain) >= 0 ? "+" : ""}
                          {Number(cmp.new_course_gain).toFixed(3)} CGPA
                        </p>
                      </div>

                      <button
                        type="button"
                        aria-label="Delete comparison"
                        onClick={() => handleDeleteComparison(cmp.id)}
                        className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-control text-faint hover:bg-danger-soft hover:text-danger"
                      >
                        &times;
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="overflow-hidden rounded-panel bg-surface p-4 md:rounded-[24px] md:p-6">
              <span className="text-[11px] font-semibold tracking-wider text-faint uppercase sm:text-[12px]">
                NSU policy
              </span>
              <h2 className="mt-0.5 text-[16px] leading-[1.3] font-semibold text-ink sm:text-[18px]">
                Grading &amp; retake rules
              </h2>
              <ul className="mt-2.5 space-y-1.5 text-[12px] leading-relaxed text-soft sm:mt-3 sm:space-y-2 sm:text-[13px]">
                <li>
                  &bull; Retakes are allowed only while the best grade is below{" "}
                  <strong className="font-semibold text-ink">B+ (3.30)</strong>.
                </li>
                <li>
                  &bull; Only the <strong className="font-semibold text-ink">best grade</strong>{" "}
                  counts; course credits are counted once.
                </li>
                <li>
                  &bull; <strong className="font-semibold text-ink">F (0.0)</strong> counts in CGPA
                  but earns 0 graduation credits.
                </li>
                <li>
                  &bull; <strong className="font-semibold text-ink">I / W</strong> grades are
                  excluded and never block a retake.
                </li>
              </ul>
            </section>

            {/* Visible Voice + Text Chat Box */}
            {renderVoiceTextChatBox()}
          </div>
        </div>
      )}

      {/* Modal 1: Fast Baseline Setup */}
      {isBaselineModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
          <div className="w-full max-w-sm rounded-panel bg-surface p-6">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h3 className="text-[18px] font-semibold text-ink">Baseline Setup</h3>
              <button
                type="button"
                onClick={() => setIsBaselineModalOpen(false)}
                className="min-h-[36px] min-w-[36px] text-soft hover:text-ink"
              >
                &times;
              </button>
            </div>

            <form onSubmit={handleSaveBaseline} noValidate className="mt-4">
              <FieldGroup>
                <Field data-invalid={Boolean(baselineForm.formState.errors.priorCredits)}>
                  <FieldLabel
                    htmlFor="baseline-credits"
                    className="text-[13px] font-medium text-ink"
                  >
                    Completed Credits So Far
                  </FieldLabel>
                  <Input
                    id="baseline-credits"
                    type="text"
                    inputMode="numeric"
                    placeholder="e.g. 96"
                    aria-invalid={Boolean(baselineForm.formState.errors.priorCredits)}
                    className="mt-1.5 min-h-[48px] rounded-control border border-edge/50 bg-tint px-3.5 text-[16px] font-semibold text-ink tabular-nums focus:border-brand focus:outline-none"
                    {...baselineForm.register("priorCredits", { valueAsNumber: true })}
                  />
                  <FieldError errors={[baselineForm.formState.errors.priorCredits]} />
                </Field>

                <Field data-invalid={Boolean(baselineForm.formState.errors.priorCgpa)}>
                  <FieldLabel htmlFor="baseline-cgpa" className="text-[13px] font-medium text-ink">
                    Current CGPA
                  </FieldLabel>
                  <Input
                    id="baseline-cgpa"
                    type="text"
                    inputMode="decimal"
                    placeholder="e.g. 3.40"
                    aria-invalid={Boolean(baselineForm.formState.errors.priorCgpa)}
                    className="mt-1.5 min-h-[48px] rounded-control border border-edge/50 bg-tint px-3.5 text-[16px] font-semibold text-ink tabular-nums focus:border-brand focus:outline-none"
                    {...baselineForm.register("priorCgpa", { valueAsNumber: true })}
                  />
                  <FieldError errors={[baselineForm.formState.errors.priorCgpa]} />
                </Field>
              </FieldGroup>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsBaselineModalOpen(false)}
                  className="min-h-[44px] rounded-control px-4 text-[14px] font-semibold text-soft hover:bg-tint"
                >
                  Cancel
                </button>
                <Button type="submit" className="min-h-[44px] rounded-control px-5 text-[14px]">
                  Save Baseline
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 2: Add Attempt */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
          <div className="w-full max-w-md rounded-panel bg-surface p-6">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h3 className="text-[18px] font-semibold text-ink">Add Academic Attempt</h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="min-h-[36px] min-w-[36px] text-soft hover:text-ink"
              >
                &times;
              </button>
            </div>

            <form onSubmit={handleAddAttempt} noValidate className="mt-4">
              <FieldGroup className="gap-4">
                <Field data-invalid={Boolean(attemptForm.formState.errors.courseCode)}>
                  <FieldLabel
                    htmlFor="attempt-course-code"
                    className="text-[13px] font-medium text-ink"
                  >
                    Course Code
                  </FieldLabel>
                  <Input
                    id="attempt-course-code"
                    type="text"
                    placeholder="e.g. CSE225"
                    aria-invalid={Boolean(attemptForm.formState.errors.courseCode)}
                    className="mt-1 min-h-[48px] rounded-control border border-edge/50 bg-tint px-3.5 text-[16px] font-semibold text-ink uppercase focus:border-brand focus:outline-none"
                    {...attemptForm.register("courseCode")}
                  />
                  <FieldError errors={[attemptForm.formState.errors.courseCode]} />
                </Field>

                <Field data-invalid={Boolean(attemptForm.formState.errors.courseTitle)}>
                  <FieldLabel
                    htmlFor="attempt-course-title"
                    className="text-[13px] font-medium text-ink"
                  >
                    Course Title
                  </FieldLabel>
                  <Input
                    id="attempt-course-title"
                    type="text"
                    placeholder="e.g. Data Structures"
                    aria-invalid={Boolean(attemptForm.formState.errors.courseTitle)}
                    className="mt-1 min-h-[48px] rounded-control border border-edge/50 bg-tint px-3.5 text-[16px] text-ink focus:border-brand focus:outline-none"
                    {...attemptForm.register("courseTitle")}
                  />
                  <FieldError errors={[attemptForm.formState.errors.courseTitle]} />
                </Field>

                <div className="grid grid-cols-2 gap-3">
                  <Field data-invalid={Boolean(attemptForm.formState.errors.grade)}>
                    <FieldLabel
                      htmlFor="attempt-grade"
                      className="text-[13px] font-medium text-ink"
                    >
                      Grade
                    </FieldLabel>
                    <Controller
                      control={attemptForm.control}
                      name="grade"
                      render={({ field }) => (
                        <Select
                          value={field.value}
                          onValueChange={(value) => {
                            if (value !== null) field.onChange(value);
                          }}
                        >
                          <SelectTrigger
                            id="attempt-grade"
                            aria-invalid={Boolean(attemptForm.formState.errors.grade)}
                            className="mt-1 min-h-[48px] w-full rounded-control border border-edge/50 bg-tint px-3.5 text-[16px] font-semibold focus:border-brand focus:outline-none"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {Object.keys(NSU_SCALE.points).map((g) => (
                              <SelectItem key={g} value={g}>
                                {g} ({gradePoints(g)?.toFixed(1)})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    />
                    <FieldError errors={[attemptForm.formState.errors.grade]} />
                  </Field>
                  <Field data-invalid={Boolean(attemptForm.formState.errors.credits)}>
                    <FieldLabel
                      htmlFor="attempt-credits"
                      className="text-[13px] font-medium text-ink"
                    >
                      Credits
                    </FieldLabel>
                    <Input
                      id="attempt-credits"
                      type="text"
                      inputMode="numeric"
                      aria-invalid={Boolean(attemptForm.formState.errors.credits)}
                      className="mt-1 min-h-[48px] rounded-control border border-edge/50 bg-tint px-3.5 text-[16px] font-semibold text-ink tabular-nums focus:border-brand focus:outline-none"
                      {...attemptForm.register("credits", { valueAsNumber: true })}
                    />
                    <FieldError errors={[attemptForm.formState.errors.credits]} />
                  </Field>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <Field data-invalid={Boolean(attemptForm.formState.errors.faculty)}>
                    <FieldLabel
                      htmlFor="attempt-faculty"
                      className="text-[13px] font-medium text-ink"
                    >
                      Faculty Initial
                    </FieldLabel>
                    <Input
                      id="attempt-faculty"
                      type="text"
                      placeholder="e.g. TAS"
                      aria-invalid={Boolean(attemptForm.formState.errors.faculty)}
                      className="mt-1 min-h-[48px] rounded-control border border-edge/50 bg-tint px-3.5 text-[16px] font-semibold text-ink uppercase focus:border-brand focus:outline-none"
                      {...attemptForm.register("faculty")}
                    />
                    <FieldError errors={[attemptForm.formState.errors.faculty]} />
                  </Field>
                  <Field data-invalid={Boolean(attemptForm.formState.errors.term)}>
                    <FieldLabel htmlFor="attempt-term" className="text-[13px] font-medium text-ink">
                      Term
                    </FieldLabel>
                    <Controller
                      control={attemptForm.control}
                      name="term"
                      render={({ field }) => (
                        <Select
                          value={field.value}
                          onValueChange={(value) => {
                            if (value !== null) field.onChange(value);
                          }}
                        >
                          <SelectTrigger
                            id="attempt-term"
                            aria-invalid={Boolean(attemptForm.formState.errors.term)}
                            className="mt-1 min-h-[48px] w-full rounded-control border border-edge/50 bg-tint px-3.5 text-[16px] font-semibold focus:border-brand focus:outline-none"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {allTerms.map((t) => (
                              <SelectItem key={t} value={t}>
                                {t}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    />
                    <FieldError errors={[attemptForm.formState.errors.term]} />
                  </Field>
                </div>
              </FieldGroup>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="min-h-[44px] rounded-control px-4 text-[14px] font-semibold text-soft hover:bg-tint"
                >
                  Cancel
                </button>
                <Button type="submit" className="min-h-[44px] rounded-control px-5 text-[14px]">
                  Save Attempt
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 3: Enroll Current Course */}
      {isEnrollModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
          <div className="w-full max-w-md rounded-panel bg-surface p-6">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h3 className="text-[18px] font-semibold text-ink">
                Enroll in {formatTerm(activeTerm)}
              </h3>
              <button
                type="button"
                onClick={() => setIsEnrollModalOpen(false)}
                className="min-h-[36px] min-w-[36px] text-soft hover:text-ink"
              >
                &times;
              </button>
            </div>

            <form onSubmit={handleEnrollCourse} className="mt-4 space-y-4">
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label htmlFor="enroll-code" className="block text-[13px] font-medium text-ink">
                    Course Code
                  </label>
                  <input
                    id="enroll-code"
                    type="text"
                    placeholder="e.g. CSE327"
                    value={enCode}
                    onChange={(e) => setEnCode(e.target.value)}
                    className="mt-1 min-h-[48px] w-full rounded-control border border-edge/50 bg-tint px-3.5 text-[16px] font-semibold text-ink uppercase focus:border-brand focus:outline-none"
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="enroll-section"
                    className="block text-[13px] font-medium text-ink"
                  >
                    Section
                  </label>
                  <input
                    id="enroll-section"
                    type="text"
                    inputMode="numeric"
                    placeholder="1"
                    value={enSectionInput}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/[^0-9]/g, "").slice(0, 2);
                      setEnSectionInput(digits);
                    }}
                    className="mt-1 min-h-[48px] w-full rounded-control border border-edge/50 bg-tint px-3.5 text-center text-[16px] font-semibold text-ink tabular-nums focus:border-brand focus:outline-none"
                    required
                  />
                </div>
              </div>

              <div>
                <label htmlFor="enroll-title" className="block text-[13px] font-medium text-ink">
                  Course Title
                </label>
                <input
                  id="enroll-title"
                  type="text"
                  placeholder="e.g. Software Engineering"
                  value={enTitle}
                  onChange={(e) => setEnTitle(e.target.value)}
                  className="mt-1 min-h-[48px] w-full rounded-control border border-edge/50 bg-tint px-3.5 text-[16px] text-ink focus:border-brand focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="enroll-faculty"
                    className="block text-[13px] font-medium text-ink"
                  >
                    Faculty Initial
                  </label>
                  <input
                    id="enroll-faculty"
                    type="text"
                    placeholder="e.g. AFE"
                    value={enFaculty}
                    onChange={(e) => setEnFaculty(e.target.value)}
                    className="mt-1 min-h-[48px] w-full rounded-control border border-edge/50 bg-tint px-3.5 text-[16px] font-semibold text-ink uppercase focus:border-brand focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="enroll-credits"
                    className="block text-[13px] font-medium text-ink"
                  >
                    Credits
                  </label>
                  <input
                    id="enroll-credits"
                    type="text"
                    inputMode="numeric"
                    placeholder="3"
                    value={enCreditsInput}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/[^0-9]/g, "").slice(0, 2);
                      setEnCreditsInput(digits);
                    }}
                    className="mt-1 min-h-[48px] w-full rounded-control border border-edge/50 bg-tint px-3.5 text-[16px] font-semibold text-ink tabular-nums focus:border-brand focus:outline-none"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="enroll-schedule"
                    className="block text-[13px] font-medium text-ink"
                  >
                    Days &amp; Time
                  </label>
                  <input
                    id="enroll-schedule"
                    type="text"
                    placeholder="ST 11:20 AM - 12:50 PM"
                    value={enSchedule}
                    onChange={(e) => setEnSchedule(e.target.value)}
                    className="mt-1 min-h-[48px] w-full rounded-control border border-edge/50 bg-tint px-3.5 text-[15px] text-ink focus:border-brand focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="enroll-room" className="block text-[13px] font-medium text-ink">
                    Room
                  </label>
                  <input
                    id="enroll-room"
                    type="text"
                    placeholder="e.g. SAC 402"
                    value={enRoom}
                    onChange={(e) => setEnRoom(e.target.value)}
                    className="mt-1 min-h-[48px] w-full rounded-control border border-edge/50 bg-tint px-3.5 text-[16px] text-ink focus:border-brand focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsEnrollModalOpen(false)}
                  className="min-h-[44px] rounded-control px-4 text-[14px] font-semibold text-soft hover:bg-tint"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] rounded-control bg-brand px-5 text-[14px] font-semibold text-primary-foreground"
                >
                  Enroll Course
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 4: Custom Semester Input */}
      {isCustomTermModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
          <div className="w-full max-w-sm rounded-panel bg-surface p-6">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h3 className="text-[18px] font-semibold text-ink">Add Custom Semester</h3>
              <button
                type="button"
                onClick={() => setIsCustomTermModalOpen(false)}
                className="min-h-[36px] min-w-[36px] text-soft hover:text-ink"
              >
                &times;
              </button>
            </div>

            <form onSubmit={handleCreateCustomTerm} className="mt-4 space-y-4">
              <div>
                <label className="block text-[13px] font-medium text-ink">
                  Semester Name &amp; Year
                </label>
                <input
                  type="text"
                  placeholder="e.g. Spring 2027"
                  value={customTermInput}
                  onChange={(e) => setCustomTermInput(e.target.value)}
                  className="mt-1.5 min-h-[48px] w-full rounded-control border border-edge/50 bg-tint px-3.5 text-[16px] font-semibold text-ink focus:border-brand focus:outline-none"
                  autoFocus
                  required
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsCustomTermModalOpen(false)}
                  className="min-h-[44px] rounded-control px-4 text-[14px] font-semibold text-soft hover:bg-tint"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] rounded-control bg-brand px-5 text-[14px] font-semibold text-primary-foreground"
                >
                  Add &amp; Select
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

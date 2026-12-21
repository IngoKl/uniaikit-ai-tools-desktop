/**
 * Mock of the `courses` operations: three courses (one begun in the app, one
 * finished with its certificate, one not started), a way with a branching
 * choice, quizzes of every subtype graded by a key the payload never shows
 * (with limited attempts), an essay, an image, a video with two caption
 * tracks, a callout, a flashcards block (its deck is `deck_ids` of the
 * course) and a block the app opens in the browser. The payloads follow the
 * contract's per-kind `data` schemas. Errors as the contract names them:
 * `course_not_found`, `course_not_started`, `course_step_unavailable`,
 * `course_step_not_found`, `course_view_unavailable`, `course_nothing_to_reset`,
 * `course_step_pending` (with `pending`, `failed`,
 * `waiting`), `course_nothing_to_switch`, `course_block_in_browser`, `attempts_used`, `validation_error`.
 * Spread into `createHandlers` (`handlers.ts`); `resetCourses` restores the runs.
 */
import { HttpResponse, http } from "msw";
import type {
  CourseCompletion,
  CourseEnrollment,
  CourseLearningPath,
  CourseLesson,
  CoursePathLine,
  CourseResultRow,
  CourseSwitch,
  CourseView,
} from "@/api/types";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { MOCK_COURSE_DECK_ID, MOCK_COURSE_DECK_TITLE } from "./flashcards";

export const MOCK_COURSE_ID = "c0a1b2c3-0001-4a00-8000-00000000c001";
export const MOCK_DONE_COURSE_ID = "c0a1b2c3-0002-4a00-8000-00000000c002";
export const MOCK_SHORT_COURSE_ID = "c0a1b2c3-0003-4a00-8000-00000000c003";
const IMAGE_ASSET = "a0a0a0a0-0001-4a00-8000-00000000a001";
const VIDEO_ASSET = "a0a0a0a0-0002-4a00-8000-00000000a002";
/** The video's captions: one with its language and name, one the author left blank. */
const CAPTIONS_DE_ASSET = "a0a0a0a0-0003-4a00-8000-00000000a003";
const CAPTIONS_BLANK_ASSET = "a0a0a0a0-0004-4a00-8000-00000000a004";
const mediaUrl = (courseId: string, asset: string) =>
  `${MOCK_PLATFORM_URL}/api/v1/courses/${courseId}/media/${asset}`;

const WEBVTT = "WEBVTT\n\n00:00.000 --> 00:03.000\nIm Video erfährst du, wie du zitierst.\n";

/** A plain 480×180 PNG, enough for an `<img>` and a cover. */
const PIXEL = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAeAAAAC0CAIAAADD3miXAAACl0lEQVR4nO3UMREAIBDAsPdvjg0FCMEAOx1yFwGdOmsfAILmewEATwYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRBg0QZdAAUQYNEGXQAFEGDRBl0ABRF6P9z5otMUaIAAAAAElFTkSuQmCC",
  ),
  (char) => char.charCodeAt(0),
);

type Loose = Record<string, unknown>;

/** What a block holds on the platform: the key stays here, `data` is what the web player gets. */
interface MockBlock {
  id: string;
  kind: string;
  label: string;
  data: Loose;
  /** The step waits for it. */
  required?: boolean;
  mustPass?: boolean;
  supported?: boolean;
  asset?: string;
  notice?: string[];
  /** The answer key of a quiz. */
  key?: Loose;
  maxAttempts?: number;
}

interface MockStep {
  id: string;
  title: string;
  blocks: MockBlock[];
}

interface MockLesson {
  id: string;
  title: string;
  summative?: boolean;
  steps: MockStep[];
}

const text = (id: string, markdown: string): MockBlock => ({
  id,
  kind: "text",
  label: "Text",
  data: { markdown },
});

function lessons(): MockLesson[] {
  return [
    {
      id: "l-grundlagen",
      title: "Grundlagen",
      steps: [
        {
          id: "s-start",
          title: "Was ist gute wissenschaftliche Praxis?",
          blocks: [
            text(
              "b-text",
              "Gute wissenschaftliche Praxis heißt, **sorgfältig**, *nachvollziehbar* und ehrlich zu arbeiten.\n\n- Quellen nennen\n- Daten sauber dokumentieren\n- Ergebnisse nicht beschönigen",
            ),
            {
              id: "b-callout",
              kind: "callout",
              label: "Hinweis",
              data: {
                tone: "tip",
                title: "",
                markdown: "Lege dir **früh** eine Literaturverwaltung an.",
              },
            },
            {
              id: "b-image",
              kind: "image",
              label: "Bild",
              data: {
                asset: IMAGE_ASSET,
                alt: "Ein Diagramm vom Weg einer Hypothese zur Veröffentlichung",
                caption: "Vom Einfall zur Veröffentlichung",
                decorative: false,
              },
              asset: IMAGE_ASSET,
            },
            {
              id: "b-video",
              kind: "video",
              label: "Video",
              data: {
                asset: VIDEO_ASSET,
                captions: [CAPTIONS_DE_ASSET, CAPTIONS_BLANK_ASSET],
                caption_tracks: [
                  {
                    id: CAPTIONS_DE_ASSET,
                    language: "de",
                    label: "Deutsch",
                    media_url: mediaUrl(MOCK_COURSE_ID, CAPTIONS_DE_ASSET),
                  },
                  {
                    id: CAPTIONS_BLANK_ASSET,
                    language: "",
                    label: "",
                    media_url: mediaUrl(MOCK_COURSE_ID, CAPTIONS_BLANK_ASSET),
                  },
                ],
                title: "Zitieren in drei Minuten",
                transcript: "Im Video erfährst du, **wie** du richtig zitierst.",
              },
              asset: VIDEO_ASSET,
            },
            {
              id: "b-cards",
              kind: "flashcards",
              label: "Lernkarten",
              supported: false,
              data: {
                deck_key: MOCK_COURSE_DECK_ID,
                title: "Statistik-Grundlagen",
                card_count: 1,
                study_url: "",
                required_cards: 1,
              },
            },
          ],
        },
        {
          id: "s-quiz",
          title: "Teste dein Wissen",
          blocks: [
            {
              id: "b-single",
              kind: "quiz",
              label: "Quizfrage",
              required: true,
              maxAttempts: 2,
              data: {
                subtype: "single",
                prompt: "Wann musst du eine **fremde Idee** kenntlich machen?",
                points: 1,
                shuffle: false,
                max_attempts: 2,
                options: [
                  { id: "o1", text: "Nur bei wörtlichen Zitaten" },
                  { id: "o2", text: "Immer, auch bei sinngemäßer Wiedergabe" },
                  { id: "o3", text: "Nie, wenn sie allgemein bekannt ist" },
                ],
              },
              key: { correct: "o2", explanation: "Auch eine Paraphrase braucht einen Beleg." },
            },
            {
              id: "b-multiple",
              kind: "quiz",
              label: "Quizfrage",
              required: true,
              data: {
                subtype: "multiple",
                prompt: "Welche Angaben gehören in eine Quellenangabe?",
                points: 2,
                shuffle: false,
                max_attempts: 0,
                options: [
                  { id: "m1", text: "Autor*in" },
                  { id: "m2", text: "Erscheinungsjahr" },
                  { id: "m3", text: "Lieblingsfarbe" },
                ],
              },
              key: { correct: ["m1", "m2"] },
            },
            {
              id: "b-tf",
              kind: "quiz",
              label: "Quizfrage",
              data: {
                subtype: "true_false",
                prompt: "Eine Quelle aus dem Internet braucht keinen Beleg.",
                points: 1,
                shuffle: false,
                max_attempts: 0,
              },
              key: { correct: false },
            },
          ],
        },
        {
          id: "s-cloze",
          title: "Lücken füllen und ordnen",
          blocks: [
            {
              id: "b-text-entry",
              kind: "quiz",
              label: "Quizfrage",
              required: true,
              data: {
                subtype: "text_entry",
                prompt: "Wie heißt die Kurzform für „und andere“ in einer Quellenangabe?",
                points: 1,
                shuffle: false,
                max_attempts: 0,
              },
              key: { accepted: ["et al.", "et al"] },
            },
            {
              id: "b-cloze",
              kind: "quiz",
              label: "Lückentext",
              data: {
                subtype: "cloze",
                prompt: "Ergänze den Satz.",
                points: 2,
                shuffle: false,
                max_attempts: 0,
                text: "Ein {{luecke-1}} fasst eine Arbeit kurz zusammen, die {{luecke-2}} nennt die verwendeten Quellen.",
                gaps: [
                  { id: "luecke-1", options: [] },
                  { id: "luecke-2", options: ["Bibliografie", "Einleitung", "Danksagung"] },
                ],
              },
              key: { gaps: { "luecke-1": ["abstract"], "luecke-2": ["Bibliografie"] } },
            },
            {
              id: "b-ordering",
              kind: "quiz",
              label: "Reihenfolge",
              data: {
                subtype: "ordering",
                prompt: "Bringe die Schritte einer Recherche in die richtige Reihenfolge.",
                points: 1,
                shuffle: false,
                max_attempts: 0,
                items: [
                  { id: "r3", text: "Quellen auswerten" },
                  { id: "r1", text: "Fragestellung klären" },
                  { id: "r2", text: "Literatur suchen" },
                ],
              },
              key: { order: ["r1", "r2", "r3"] },
            },
          ],
        },
      ],
    },
    {
      id: "l-vertiefung",
      title: "Vertiefung",
      steps: [
        {
          id: "s-way",
          title: "Wähle deinen Weg",
          blocks: [
            {
              id: "b-choice",
              kind: "choice",
              label: "Auswahl des Wegs",
              required: true,
              data: {
                prompt: "Wie möchtest du weitermachen?",
                options: [
                  { id: "c-a", label: "Mit Beispielen", description: "Praxisnah, mit Fällen." },
                  { id: "c-b", label: "Mit Regeln", description: "Kurz und systematisch." },
                ],
              },
            },
          ],
        },
        {
          id: "s-a",
          title: "Beispiele aus der Praxis",
          blocks: [
            text("b-a", "Ein **Beispiel**: Eine Studentin übernimmt einen Absatz ohne Beleg."),
          ],
        },
        {
          id: "s-b",
          title: "Die Regeln im Überblick",
          blocks: [text("b-b", "1. Belegen.\n2. Dokumentieren.\n3. Ehrlich bleiben.")],
        },
        {
          id: "s-essay",
          title: "Schreibe eine Reflexion",
          blocks: [
            {
              id: "b-essay",
              kind: "essay",
              label: "Freitext",
              required: true,
              mustPass: true,
              notice: [
                "Das Modell bewertet deine Antwort. Es kann Fehler machen.",
                "Dein Text wird an die Anbieter*in des Modells gesendet.",
              ],
              data: {
                prompt: "Beschreibe in **mindestens 5 Wörtern**, wie du Quellen verwaltest.",
                min_words: 5,
                max_words: 200,
                rubric_markdown: "- Nachvollziehbar\n- Vollständig",
              },
            },
            {
              id: "b-interview",
              kind: "interview",
              label: "Interview",
              supported: false,
              data: {},
              notice: ["Das Modell führt das Gespräch mit dir."],
            },
          ],
        },
      ],
    },
    {
      id: "l-pruefung",
      title: "Abschlussprüfung",
      summative: true,
      steps: [
        {
          id: "s-final",
          title: "Abschlussfrage",
          blocks: [
            {
              id: "b-final",
              kind: "quiz",
              label: "Quizfrage",
              required: true,
              mustPass: true,
              data: {
                subtype: "true_false",
                prompt: "Wissenschaftliche Arbeit braucht nachvollziehbare Quellen.",
                points: 1,
                shuffle: false,
                max_attempts: 0,
              },
              key: { correct: true },
            },
          ],
        },
      ],
    },
  ];
}

const SHORT_LESSONS: MockLesson[] = [
  {
    id: "l-kurz",
    title: "Datenschutz",
    steps: [
      {
        id: "s-kurz",
        title: "Deine Daten, deine Rechte",
        blocks: [text("b-kurz", "Du darfst wissen, **welche Daten** über dich gespeichert sind.")],
      },
    ],
  },
];

interface Answer {
  answer: unknown;
  verdict: Loose;
  attempts: number;
}

interface Run {
  started: boolean;
  completedAt: string | null;
  seen: Set<string>;
  current: string;
  picks: Record<string, string>;
  answers: Map<string, Answer>;
  /** The version the run is on; a run begun here is on 1. */
  version: number;
  /** What `switchCourseVersion` would do, while the run is on an older version. */
  switchInfo: CourseSwitch | null;
}

function newRun(): Run {
  return {
    started: false,
    completedAt: null,
    seen: new Set(),
    current: "",
    picks: {},
    answers: new Map(),
    version: 1,
    switchInfo: null,
  };
}

let runs: Record<string, Run> = {};

/** The person's choices about the others in the course: left out of their list, told about it. */
const peers = { hidden: false, noticeSeen: false };

/** The other learners „Lernende“ lists; the person is not among them. */
const OTHER_LEARNERS = [
  { name: "Anna Beispiel", initials: "AB" },
  { name: "Ben Muster", initials: "BM" },
  { name: "Carla", initials: "C" },
];

/** Restores every run to its start, for tests that take the course again. */
export function resetCourses() {
  peers.hidden = false;
  peers.noticeSeen = false;
  runs = {
    [MOCK_COURSE_ID]: newRun(),
    [MOCK_SHORT_COURSE_ID]: newRun(),
  };
}
resetCourses();

/**
 * Makes a newer version available to the run seeded for the course: the
 * person's run stays on version 1 and `switch` counts what would carry over.
 */
export function seedNewerVersion(courseId: string, info: CourseSwitch) {
  const run = runs[courseId];
  if (run === undefined) throw new Error("seed the run first");
  run.switchInfo = info;
}

/** Puts the person's run at a step, as if they had come that far (for tests that start midway). */
export function seedCourseRun(courseId: string, current: string, seen: string[] = []) {
  const run = newRun();
  run.started = true;
  run.current = current;
  run.seen = new Set(seen);
  runs[courseId] = run;
}

/**
 * Puts the person's run at its end, finished, with one stored quiz answer, as a
 * run is that the person reads again (`reviewing`).
 */
export function seedCompletedRun(courseId: string) {
  const run = newRun();
  run.started = true;
  run.current = "end";
  run.completedAt = "2026-12-20T10:00:00Z";
  run.seen = new Set(["s-start", "s-quiz", "s-cloze", "s-way", "s-a", "s-essay", "s-final"]);
  run.picks["b-choice"] = "c-a";
  run.answers.set(blockKey("s-quiz", "b-single"), {
    answer: "o2",
    attempts: 1,
    verdict: {
      block: "b-single",
      correct: true,
      passed: true,
      score: 1,
      max_score: 1,
      feedback: "Genau.",
      explanation: "",
      solution: [],
      option_feedback: {},
      gaps: {},
      attempts: 1,
      attempts_left: 1,
    },
  });
  runs[courseId] = run;
}

const COURSES = [
  {
    id: MOCK_COURSE_ID,
    title: "Wissenschaftliches Arbeiten",
    summary: "Quellen finden, belegen und ehrlich damit umgehen.",
    level: "intro",
    duration_minutes: 45,
    cover_url: mediaUrl(MOCK_COURSE_ID, IMAGE_ASSET),
    role: "learner",
    deckIds: [MOCK_COURSE_DECK_ID],
    showsLearners: true,
    showsPath: true,
    lessons,
  },
  {
    id: MOCK_DONE_COURSE_ID,
    title: "Methoden I",
    summary: "Grundlagen der empirischen Forschung.",
    level: "advanced",
    duration_minutes: 90,
    cover_url: null,
    role: "learner",
    deckIds: [] as string[],
    showsLearners: false,
    showsPath: true,
    lessons: () => SHORT_LESSONS,
  },
  {
    id: MOCK_SHORT_COURSE_ID,
    title: "Datenschutz im Studium",
    summary: "",
    level: "",
    duration_minutes: null,
    cover_url: null,
    role: null,
    deckIds: [] as string[],
    showsLearners: false,
    showsPath: false,
    lessons: () => SHORT_LESSONS,
  },
];

type MockCourse = (typeof COURSES)[number];

/** The way through the course: the picks of its choice blocks decide the branch. */
function pathOf(course: MockCourse, run: Run): string[] {
  const all = course.lessons().flatMap((lesson) => lesson.steps.map((step) => step.id));
  if (course.id !== MOCK_COURSE_ID) return all;
  const pick = run.picks["b-choice"];
  return all.filter((id) => (id === "s-a" ? pick === "c-a" : id === "s-b" ? pick === "c-b" : true));
}

function findStep(course: MockCourse, stepId: string) {
  for (const lesson of course.lessons()) {
    const step = lesson.steps.find((entry) => entry.id === stepId);
    if (step !== undefined) return { lesson, step };
  }
  return null;
}

const blockKey = (stepId: string, blockId: string) => `${stepId}/${blockId}`;

function blocksOf(course: MockCourse): { stepId: string; block: MockBlock }[] {
  return course
    .lessons()
    .flatMap((lesson) =>
      lesson.steps.flatMap((step) => step.blocks.map((block) => ({ stepId: step.id, block }))),
    );
}

function completionOf(course: MockCourse, run: Run, path: string[]): CourseCompletion {
  const onPath = blocksOf(course).filter(({ stepId }) => path.includes(stepId));
  const graded = onPath.filter(
    ({ block }) => block.required === true && (block.kind === "quiz" || block.kind === "essay"),
  );
  const missing = graded.filter(
    ({ stepId, block }) => !run.answers.has(blockKey(stepId, block.id)),
  );
  const finished = run.current === "end";
  const scored = graded.flatMap(({ stepId, block }) => {
    const verdict = run.answers.get(blockKey(stepId, block.id))?.verdict;
    return typeof verdict?.score === "number" && typeof verdict.max_score === "number"
      ? [{ score: verdict.score, max: verdict.max_score }]
      : [];
  });
  const total = scored.reduce((sum, entry) => sum + entry.max, 0);
  const got = scored.reduce((sum, entry) => sum + entry.score, 0);
  const unseen = path.filter((id) => !run.seen.has(id)).length;
  return {
    complete: finished && missing.length === 0 && run.completedAt !== null,
    finished,
    share: total > 0 ? got / total : null,
    summative_share: null,
    summative_met: true,
    missing_assessments: missing.length,
    pending_assessments: 0,
    unmet_goals: 0,
    unseen_steps: unseen,
  };
}

function enrollmentOf(course: MockCourse, run: Run): CourseEnrollment | null {
  if (!run.started) return null;
  return {
    status: run.completedAt === null ? "active" : "completed",
    current_step: run.current,
    steps_seen: run.seen.size,
    steps_total: pathOf(course, run).length,
    started_at: "2026-12-10T09:00:00Z",
    completed_at: run.completedAt,
  };
}

function doneEnrollment(): CourseEnrollment {
  return {
    status: "completed",
    current_step: "end",
    steps_seen: 1,
    steps_total: 1,
    started_at: "2026-11-02T09:00:00Z",
    completed_at: "2026-11-05T17:00:00Z",
  };
}

/** The version „Methoden I“ offers to the person who finished version 1. */
const DONE_NEWER_VERSION = 2;

/** „Methoden I“ is finished until the person takes it again. */
function isDone(course: MockCourse): boolean {
  return course.id === MOCK_DONE_COURSE_ID && runs[course.id]?.started !== true;
}

/** A finished course, or a run that finished, is read again: steps open on the person's own way, answers locked. */
function isReviewing(course: MockCourse): boolean {
  return isDone(course) || runs[course.id]?.completedAt != null;
}

/** Whether the person has progress under way to clear (a finished course has none). */
function mayReset(course: MockCourse): boolean {
  const run = runs[course.id];
  return (
    !isDone(course) &&
    run !== undefined &&
    run.started &&
    run.completedAt === null &&
    (run.seen.size > 0 || run.answers.size > 0)
  );
}

function summaryOf(course: MockCourse) {
  const done = isDone(course);
  const run = runs[course.id];
  return {
    id: course.id,
    title: course.title,
    summary: course.summary,
    language: "de",
    level: course.level,
    duration_minutes: course.duration_minutes,
    cover_url: course.cover_url,
    role: course.role,
    enrollment: done ? doneEnrollment() : run === undefined ? null : enrollmentOf(course, run),
    web_url: `${MOCK_PLATFORM_URL}/user/content/courses/${course.id}/`,
  };
}

function viewOf(course: MockCourse): CourseView {
  const done = isDone(course);
  const run = done ? undefined : runs[course.id];
  const path =
    run === undefined
      ? course.lessons().flatMap((l) => l.steps.map((s) => s.id))
      : pathOf(course, run);
  const outline: CourseLesson[] = course
    .lessons()
    .map((lesson) => ({
      id: lesson.id,
      title: lesson.title,
      summative: lesson.summative === true,
      steps: lesson.steps.map((step) => {
        const seen = done || (run?.seen.has(step.id) ?? false);
        const current = run !== undefined && run.current === step.id;
        return {
          id: step.id,
          title: step.title,
          seen,
          on_path: path.includes(step.id),
          current,
          available: done || (run?.started === true && (seen || current)),
        };
      }),
    }))
    .filter((lesson) => lesson.steps.some((step) => step.on_path) || !run?.started);
  const completion: CourseCompletion | null = done
    ? {
        complete: true,
        finished: true,
        share: 0.9,
        summative_share: null,
        summative_met: true,
        missing_assessments: 0,
        pending_assessments: 0,
        unmet_goals: 0,
        unseen_steps: 0,
      }
    : run?.started === true
      ? completionOf(course, run, path)
      : null;
  return {
    ...summaryOf(course),
    started: done || run?.started === true,
    reviewing: isReviewing(course),
    resume_step: isReviewing(course)
      ? (path[0] ?? null)
      : run?.started === true
        ? run.current
        : null,
    lessons: outline,
    completion,
    results_page: course.id === MOCK_COURSE_ID && run?.started === true,
    may_retake: done || run?.completedAt != null,
    may_reset: mayReset(course),
    learners_visible: course.showsLearners,
    learners_available: course.showsLearners && (done || run?.started === true),
    learners_notice_due: course.showsLearners && !peers.noticeSeen && !peers.hidden,
    learning_path_visible: course.showsPath,
    learning_path_available: course.showsPath && (done || run?.started === true),
    certificate_url: done ? `${MOCK_PLATFORM_URL}/user/courses/${course.id}/certificate/` : null,
    badge_url: null,
    // A finished run offers the newer version without a switch: it starts again.
    version: done ? 1 : run?.started === true ? run.version : null,
    newer_version: done ? DONE_NEWER_VERSION : (run?.switchInfo?.version ?? null),
    switch: done ? null : (run?.switchInfo ?? null),
    deck_ids: course.deckIds,
    decks: course.deckIds.map((id) => ({ id, title: MOCK_COURSE_DECK_TITLE })),
  };
}

function refusal(status: number, error: string, detail: string, extra: Loose = {}) {
  return HttpResponse.json({ success: false, error, detail, ...extra }, { status });
}

const notFound = () =>
  refusal(404, "course_not_found", "Diesen Kurs gibt es nicht oder du darfst ihn nicht öffnen.");

/** What the web player gets of a block: never the key. */
function blockPayload(course: MockCourse, stepId: string, block: MockBlock, run: Run | null) {
  const answer = run?.answers.get(blockKey(stepId, block.id));
  const state =
    answer !== undefined ? { answer: answer.answer, verdict: answer.verdict as never } : null;
  return {
    id: block.id,
    kind: block.kind,
    label: block.label,
    data: block.data,
    media_url:
      block.asset === undefined
        ? null
        : `${MOCK_PLATFORM_URL}/api/v1/courses/${course.id}/media/${block.asset}`,
    required: block.required === true,
    must_pass: block.mustPass === true,
    supported: block.supported !== false,
    policy: block.kind === "essay" ? "auto" : null,
    notice: block.notice ?? null,
    state,
    ...(block.kind === "choice" ? { picked: run?.picks[block.id] ?? null } : {}),
  };
}

const norm = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");

/** The mock's grader, one per subtype; the platform's is `courses/grading.py`. */
function gradeQuiz(block: MockBlock, answer: unknown): { fraction: number; extra: Loose } | string {
  const key = block.key ?? {};
  const data = block.data;
  const ids = (list: unknown) =>
    Array.isArray(list) ? list.map((each) => String((each as Loose).id)) : [];
  switch (data.subtype) {
    case "single": {
      if (typeof answer !== "string" || !ids(data.options).includes(answer))
        return "Wähle eine der Antworten.";
      return {
        fraction: answer === key.correct ? 1 : 0,
        extra: {
          option_feedback:
            answer === "o1" ? { o1: "Auch eine Paraphrase braucht einen Beleg." } : {},
        },
      };
    }
    case "multiple": {
      if (!Array.isArray(answer) || answer.length === 0)
        return "Wähle mindestens eine der Antworten.";
      const right = key.correct as string[];
      const same = right.length === answer.length && right.every((id) => answer.includes(id));
      // Partly right: each right pick counts, each wrong one takes one off; the marks say which.
      const hits = answer.filter((id) => right.includes(id)).length;
      const fraction = same ? 1 : Math.max(0, (hits - (answer.length - hits)) / right.length);
      const marks = Object.fromEntries(answer.map((id) => [id, right.includes(id)]));
      return { fraction, extra: fraction > 0 && !same ? { option_marks: marks } : {} };
    }
    case "true_false":
      if (typeof answer !== "boolean") return "Wähle „Richtig“ oder „Falsch“.";
      return { fraction: answer === key.correct ? 1 : 0, extra: {} };
    case "text_entry": {
      if (typeof answer !== "string" || answer.trim() === "") return "Schreibe eine Antwort.";
      const accepted = (key.accepted as string[]).map(norm);
      return { fraction: accepted.includes(norm(answer)) ? 1 : 0, extra: {} };
    }
    case "ordering": {
      if (!Array.isArray(answer)) return "Bringe alle Einträge in eine Reihenfolge.";
      const order = key.order as string[];
      return { fraction: order.every((id, index) => answer[index] === id) ? 1 : 0, extra: {} };
    }
    case "cloze": {
      if (typeof answer !== "object" || answer === null)
        return "Die Lücken passen nicht zu diesem Lückentext.";
      const given = answer as Record<string, string>;
      const accepted = key.gaps as Record<string, string[]>;
      const marks = Object.fromEntries(
        Object.entries(accepted).map(([id, list]) => [
          id,
          list.map(norm).includes(norm(given[id] ?? "")),
        ]),
      );
      const right = Object.values(marks).filter(Boolean).length;
      return { fraction: right / Object.keys(marks).length, extra: { gaps: marks } };
    }
    default:
      return "Diese Frage kann nicht bewertet werden.";
  }
}

const nothingToReset = () =>
  refusal(
    409,
    "course_nothing_to_reset",
    "Du hast in diesem Kurs keinen Fortschritt zurückzusetzen.",
  );

const viewUnavailable = () =>
  refusal(404, "course_view_unavailable", "Diese Ansicht gibt es in diesem Kurs für dich nicht.");

/** „Mein Lernweg“ as the platform builds it from the person's run: the way, and the assessments on it. */
function learningPathOf(course: MockCourse): CourseLearningPath {
  const done = isDone(course);
  const run = done ? undefined : runs[course.id];
  const way = run === undefined ? pathOf(course, newRun()) : pathOf(course, run);
  const stateOf = (id: string) =>
    done || run?.seen.has(id) === true
      ? "done"
      : run?.current === id
        ? "current"
        : way.includes(id)
          ? "open"
          : "skipped";
  const lessons = course.lessons();
  const groups = lessons.flatMap((lesson) => {
    const lines: CoursePathLine[] = lesson.steps
      .filter((step) => way.includes(step.id))
      .flatMap((step) =>
        step.blocks
          .filter((block) => block.kind === "quiz" || block.kind === "essay")
          .map((block) => {
            const answer = run?.answers.get(blockKey(step.id, block.id));
            const verdict = answer?.verdict;
            return {
              block_id: block.id,
              step_id: step.id,
              step_title: step.title,
              kind_label: block.label,
              task: String(block.data.prompt ?? "").replaceAll("**", ""),
              answered: answer !== undefined,
              score: typeof verdict?.score === "number" ? verdict.score : null,
              max_score: typeof verdict?.max_score === "number" ? verdict.max_score : null,
              passed: typeof verdict?.passed === "boolean" ? verdict.passed : null,
              counts: block.required === true,
              status: null,
              status_label: "",
              waiting: false,
              attempts: answer?.attempts ?? 0,
              attempts_limit: block.maxAttempts ?? 0,
            };
          }),
      );
    return lines.length === 0 ? [] : [{ key: lesson.id, title: lesson.title, lines }];
  });
  const steps = lessons.flatMap((lesson) => lesson.steps);
  return {
    success: true,
    completed: done || run?.completedAt != null,
    steps_done: steps.filter((step) => stateOf(step.id) === "done").length,
    steps_total: way.length,
    waiting: 0,
    summative_minimum: 0.5,
    completion: viewOf(course).completion,
    lessons: lessons.map((lesson) => ({
      title: lesson.title,
      summative: lesson.summative === true,
      steps: lesson.steps.map((step) => ({
        id: step.id,
        title: step.title,
        state: stateOf(step.id),
        readable: done || stateOf(step.id) === "done" || stateOf(step.id) === "current",
      })),
    })),
    groups,
  };
}

const learnersOf = () => ({
  success: true,
  learners: OTHER_LEARNERS,
  hidden: peers.hidden,
});

/** What a reset would clear, as the platform counts it for the run under way. */
function resetReachOf(course: MockCourse) {
  const run = runs[course.id];
  return {
    runs: 1,
    answers: run?.answers.size ?? 0,
    waiting: 0,
    languages: [] as string[],
    exam_quizzes: 1,
    exam_used: run?.answers.has(blockKey("s-final", "b-final")) === true ? 1 : 0,
    exam_returns: true,
    completions: 0,
    credentials: 0,
    evaluations: 0,
  };
}

export function courseHandlers(
  base: string,
  isAuthorized: (request: Request) => boolean,
  unauthorized: () => Response,
) {
  const find = (id: unknown) => COURSES.find((course) => course.id === id);
  return [
    http.get(`${base}/api/v1/courses/`, ({ request }) => {
      if (!isAuthorized(request)) return unauthorized();
      return HttpResponse.json({ success: true, courses: COURSES.map(summaryOf) });
    }),

    http.get(`${base}/api/v1/courses/:courseId/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const course = find(params.courseId);
      if (course === undefined) return notFound();
      return HttpResponse.json({ success: true, ...viewOf(course) });
    }),

    http.post(`${base}/api/v1/courses/:courseId/enrollment/`, async ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const course = find(params.courseId);
      if (course === undefined) return notFound();
      const body = (await request.json().catch(() => ({}))) as { retake?: unknown };
      const run = runs[course.id] ?? newRun();
      runs[course.id] = run;
      if (!run.started || body.retake === true) {
        const fresh = newRun();
        fresh.started = true;
        fresh.current = pathOf(course, fresh)[0] ?? "end";
        // A finished course starts again on the newer version it offers.
        fresh.version = isDone(course) ? DONE_NEWER_VERSION : 1;
        runs[course.id] = fresh;
      }
      return HttpResponse.json({ success: true, ...viewOf(course) });
    }),

    http.post(`${base}/api/v1/courses/:courseId/version/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const course = find(params.courseId);
      if (course === undefined) return notFound();
      const run = runs[course.id];
      if (run === undefined || !run.started || run.switchInfo === null) {
        return refusal(
          409,
          "course_nothing_to_switch",
          "Es gibt keine neue Version, zu der dein Kurs wechseln könnte.",
        );
      }
      run.version = run.switchInfo.version;
      run.switchInfo = null;
      return HttpResponse.json({ success: true, ...viewOf(course) });
    }),

    http.get(`${base}/api/v1/courses/:courseId/steps/:stepId/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const course = find(params.courseId);
      if (course === undefined) return notFound();
      const run = runs[course.id];
      const found = findStep(course, String(params.stepId));
      if (found === null) {
        return refusal(404, "course_step_not_found", "Diesen Schritt gibt es in dem Kurs nicht.");
      }
      if (isReviewing(course)) {
        const own = run === undefined || isDone(course) ? null : run;
        const way = own === null ? pathOf(course, newRun()) : pathOf(course, own);
        const at = way.indexOf(found.step.id);
        if (at < 0) {
          return refusal(
            409,
            "course_step_unavailable",
            "Dieser Schritt liegt nicht auf deinem Weg.",
          );
        }
        return HttpResponse.json({
          success: true,
          id: found.step.id,
          title: found.step.title,
          lesson_title: found.lesson.title,
          summative: found.lesson.summative === true,
          position: at + 1,
          total: way.length,
          previous_step: way[at - 1] ?? null,
          reviewing: true,
          blocks: found.step.blocks.map((block) => blockPayload(course, found.step.id, block, own)),
          web_url: `${MOCK_PLATFORM_URL}/user/content/courses/${course.id}/steps/${found.step.id}/`,
        });
      }
      if (run === undefined || !run.started) {
        return refusal(
          409,
          "course_not_started",
          "Beginne den Kurs, bevor du einen Schritt öffnest.",
        );
      }
      const path = pathOf(course, run);
      const index = path.indexOf(found.step.id);
      if (index < 0 || !(run.seen.has(found.step.id) || run.current === found.step.id)) {
        return refusal(
          409,
          "course_step_unavailable",
          "Dieser Schritt liegt noch nicht auf deinem Weg.",
        );
      }
      return HttpResponse.json({
        success: true,
        id: found.step.id,
        title: found.step.title,
        lesson_title: found.lesson.title,
        summative: found.lesson.summative === true,
        position: index + 1,
        total: path.length,
        previous_step: path[index - 1] ?? null,
        reviewing: false,
        blocks: found.step.blocks.map((block) => blockPayload(course, found.step.id, block, run)),
        web_url: `${MOCK_PLATFORM_URL}/user/content/courses/${course.id}/steps/${found.step.id}/`,
      });
    }),

    http.post(
      `${base}/api/v1/courses/:courseId/steps/:stepId/blocks/:blockId/answer/`,
      async ({ request, params }) => {
        if (!isAuthorized(request)) return unauthorized();
        const course = find(params.courseId);
        if (course === undefined) return notFound();
        const run = runs[course.id];
        if (isReviewing(course)) {
          return refusal(
            409,
            "course_step_unavailable",
            "Du siehst diesen Kurs noch einmal an; deine Antworten bleiben, wie sie sind.",
          );
        }
        if (run === undefined || !run.started) {
          return refusal(409, "course_not_started", "Beginne den Kurs, bevor du antwortest.");
        }
        const stepId = String(params.stepId);
        const found = findStep(course, stepId);
        const block = found?.step.blocks.find((entry) => entry.id === params.blockId);
        if (found === null || block === undefined) {
          return refusal(404, "course_step_not_found", "Diesen Schritt gibt es in dem Kurs nicht.");
        }
        if (block.kind !== "quiz" && block.kind !== "essay") {
          return refusal(409, "course_block_in_browser", "Diesen Teil machst du im Browser.", {
            web_url: `${MOCK_PLATFORM_URL}/user/content/courses/${course.id}/steps/${stepId}/`,
          });
        }
        const body = (await request.json()) as { answer?: unknown };
        const earlier = run.answers.get(blockKey(stepId, block.id));
        const attempts = (earlier?.attempts ?? 0) + 1;
        if (block.kind === "essay") {
          const words =
            typeof body.answer === "string"
              ? body.answer.trim().split(/\s+/).filter(Boolean).length
              : 0;
          if (words < 5) return refusal(400, "validation_error", "Schreibe mindestens 5 Wörter.");
          const verdict = {
            status: "graded",
            status_label: "Vom Modell bewertet",
            score: 8,
            max_score: 10,
            passed: true,
            feedback: "Deine Antwort ist **nachvollziehbar**. Nenne ein Beispiel für ein Werkzeug.",
            criteria: [
              {
                label: "Nachvollziehbarkeit",
                level_label: "gut",
                score: 4,
                max_score: 5,
                justification: "Der Ablauf ist klar.",
              },
              {
                label: "Vollständigkeit",
                level_label: "gut",
                score: 4,
                max_score: 5,
                justification: "Ein Beispiel fehlt.",
              },
            ],
            stored: true,
          };
          run.answers.set(blockKey(stepId, block.id), { answer: body.answer, verdict, attempts });
          return HttpResponse.json({ success: true, verdict });
        }
        const limit = block.maxAttempts ?? 0;
        if (limit > 0 && earlier !== undefined && earlier.attempts >= limit) {
          return refusal(409, "attempts_used", "Du hast alle Versuche für diese Frage genutzt.");
        }
        const graded = gradeQuiz(block, body.answer);
        if (typeof graded === "string") return refusal(400, "validation_error", graded);
        const right = graded.fraction >= 1;
        const final = limit > 0 && attempts >= limit;
        const points = typeof block.data.points === "number" ? block.data.points : 1;
        const verdict = {
          block: block.id,
          correct: right,
          passed: right,
          score: graded.fraction * points,
          max_score: points,
          feedback: right ? "Genau." : "",
          explanation: right || final ? String(block.key?.explanation ?? "") : "",
          solution: final && !right ? ["Immer, auch bei sinngemäßer Wiedergabe"] : [],
          option_feedback: {},
          gaps: {},
          ...graded.extra,
          attempts,
          attempts_left: limit > 0 ? Math.max(0, limit - attempts) : null,
        };
        run.answers.set(blockKey(stepId, block.id), { answer: body.answer, verdict, attempts });
        return HttpResponse.json({ success: true, verdict });
      },
    ),

    http.post(
      `${base}/api/v1/courses/:courseId/steps/:stepId/next/`,
      async ({ request, params }) => {
        if (!isAuthorized(request)) return unauthorized();
        const course = find(params.courseId);
        if (course === undefined) return notFound();
        const run = runs[course.id];
        const stepId = String(params.stepId);
        const found = findStep(course, stepId);
        if (found === null) {
          return refusal(404, "course_step_not_found", "Diesen Schritt gibt es in dem Kurs nicht.");
        }
        if (isReviewing(course)) {
          const way = pathOf(course, run === undefined || isDone(course) ? newRun() : run);
          return HttpResponse.json({
            success: true,
            target: way[way.indexOf(stepId) + 1] ?? "end",
            course: viewOf(course),
          });
        }
        if (run === undefined || !run.started) {
          return refusal(409, "course_not_started", "Beginne den Kurs, bevor du weitergehst.");
        }
        const body = (await request.json().catch(() => ({}))) as { picks?: Record<string, string> };
        const picks = body.picks ?? {};
        const pending: string[] = [];
        const failed: string[] = [];
        for (const block of found.step.blocks) {
          if (block.required !== true) continue;
          if (block.kind === "choice") {
            if (picks[block.id] === undefined && run.picks[block.id] === undefined)
              pending.push(block.id);
            continue;
          }
          const answer = run.answers.get(blockKey(stepId, block.id));
          if (answer === undefined) pending.push(block.id);
          else if (block.mustPass === true && answer.verdict.passed !== true) {
            pending.push(block.id);
            failed.push(block.id);
          }
        }
        if (pending.length > 0) {
          return refusal(
            409,
            "course_step_pending",
            "Bearbeite zuerst die offenen Aufgaben dieses Schritts.",
            {
              pending,
              failed,
              waiting: [],
            },
          );
        }
        Object.assign(run.picks, picks);
        run.seen.add(stepId);
        const path = pathOf(course, run);
        const next = path[path.indexOf(stepId) + 1] ?? "end";
        run.current = next;
        if (next === "end") run.completedAt = "2026-12-20T10:00:00Z";
        return HttpResponse.json({ success: true, target: next, course: viewOf(course) });
      },
    ),

    http.get(`${base}/api/v1/courses/:courseId/results/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const course = find(params.courseId);
      if (course === undefined) return notFound();
      const run = runs[course.id];
      if (course.id !== MOCK_COURSE_ID || run === undefined || !run.started) {
        return refusal(404, "course_results_unavailable", "Dieser Kurs zeigt keine Ergebnisse.");
      }
      const rows: CourseResultRow[] = blocksOf(course)
        .filter(({ block }) => block.kind === "quiz" || block.kind === "essay")
        .map(({ stepId, block }) => {
          const answer = run.answers.get(blockKey(stepId, block.id));
          const verdict = answer?.verdict;
          return {
            block_id: block.id,
            step_id: stepId,
            step_title: findStep(course, stepId)?.step.title ?? "",
            lesson_title: findStep(course, stepId)?.lesson.title ?? "",
            kind: block.kind,
            kind_label: block.label,
            prompt: String(block.data.prompt ?? ""),
            answered: answer !== undefined,
            score: typeof verdict?.score === "number" ? verdict.score : null,
            max_score: typeof verdict?.max_score === "number" ? verdict.max_score : null,
            passed: typeof verdict?.passed === "boolean" ? verdict.passed : null,
            counts: block.required === true,
            status: null,
            status_label: "",
            graded_by: answer === undefined ? null : block.kind === "essay" ? "model" : "rule",
            graded_by_label:
              answer === undefined ? null : block.kind === "essay" ? "dem Modell" : "der Regel",
            feedback: typeof verdict?.feedback === "string" ? verdict.feedback : "",
            review_note: "",
            criteria: [],
            rubric: null,
          };
        });
      return HttpResponse.json({
        success: true,
        results: rows,
        summative: [],
        completion: viewOf(course).completion,
      });
    }),

    http.get(`${base}/api/v1/courses/:courseId/learners/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const course = find(params.courseId);
      if (course === undefined) return notFound();
      if (!course.showsLearners) return viewUnavailable();
      // Opening the list is what tells the person: the platform marks the notice seen.
      peers.noticeSeen = true;
      return HttpResponse.json(learnersOf());
    }),

    http.post(
      `${base}/api/v1/courses/:courseId/learners/visibility/`,
      async ({ request, params }) => {
        if (!isAuthorized(request)) return unauthorized();
        const course = find(params.courseId);
        if (course === undefined) return notFound();
        if (!course.showsLearners) return viewUnavailable();
        const body = (await request.json().catch(() => ({}))) as { hidden?: unknown };
        if (typeof body.hidden !== "boolean") {
          return refusal(400, "validation_error", "Gib an, ob du ausgeblendet sein möchtest.");
        }
        peers.hidden = body.hidden;
        return HttpResponse.json(learnersOf());
      },
    ),

    http.post(`${base}/api/v1/courses/:courseId/learners/notice/`, async ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const course = find(params.courseId);
      if (course === undefined) return notFound();
      if (!course.showsLearners) return viewUnavailable();
      const body = (await request.json().catch(() => ({}))) as { hide?: unknown };
      peers.noticeSeen = true;
      if (body.hide === true) peers.hidden = true;
      return HttpResponse.json({ success: true, ...viewOf(course) });
    }),

    http.get(`${base}/api/v1/courses/:courseId/learning-path/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const course = find(params.courseId);
      if (course === undefined) return notFound();
      if (!course.showsPath) return viewUnavailable();
      if (!isDone(course) && runs[course.id]?.started !== true) {
        return refusal(
          409,
          "course_not_started",
          "Beginne den Kurs, bevor du deinen Lernweg siehst.",
        );
      }
      return HttpResponse.json(learningPathOf(course));
    }),

    http.get(`${base}/api/v1/courses/:courseId/reset/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const course = find(params.courseId);
      if (course === undefined) return notFound();
      if (!mayReset(course)) return nothingToReset();
      return HttpResponse.json({ success: true, reach: resetReachOf(course) });
    }),

    http.post(`${base}/api/v1/courses/:courseId/reset/`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      const course = find(params.courseId);
      if (course === undefined) return notFound();
      if (!mayReset(course)) return nothingToReset();
      const fresh = newRun();
      fresh.started = true;
      fresh.current = pathOf(course, fresh)[0] ?? "end";
      runs[course.id] = fresh;
      return HttpResponse.json({ success: true, ...viewOf(course) });
    }),

    http.get(`${base}/api/v1/courses/:courseId/media/:assetId`, ({ request, params }) => {
      if (!isAuthorized(request)) return unauthorized();
      if (find(params.courseId) === undefined) return notFound();
      if (params.assetId === IMAGE_ASSET) {
        return new HttpResponse(PIXEL, { headers: { "Content-Type": "image/png" } });
      }
      if (params.assetId === CAPTIONS_DE_ASSET || params.assetId === CAPTIONS_BLANK_ASSET) {
        return new HttpResponse(WEBVTT, { headers: { "Content-Type": "text/vtt" } });
      }
      if (params.assetId === VIDEO_ASSET) {
        return new HttpResponse(new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]), {
          headers: { "Content-Type": "video/mp4" },
        });
      }
      return refusal(404, "course_media_not_found", "Diese Datei zeigt der Kurs nicht.");
    }),
  ];
}

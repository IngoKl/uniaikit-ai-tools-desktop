/**
 * Data for the Kurse views: the courses the person may take (`listCourses`),
 * one with its outline and run (`getCourse`), beginning or resuming it
 * (`startCourse`), a step with its blocks (`getCourseStep`), an answer
 * (`answerCourseBlock`), going on (`advanceCourse`) and a block's image or
 * video (`getCourseMedia`). The app takes courses and never authors one; the
 * platform decides what is shown, which step is open and every grade.
 */
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useEffect, useRef, useState } from "react";
import { unwrap } from "@/api/client";
import { isApiError } from "@/api/errors";
import { retryWhileAtWork } from "@/api/idempotency";
import type {
  CourseAdvance,
  CourseAnswer,
  CourseDetail,
  CourseEssayBlock,
  CourseLearners,
  CourseQuizBlock,
  CourseStep,
  CourseVerdict,
} from "@/api/types";
import { useDraft, useDrafts } from "@/app/drafts";
import { queryKeys } from "@/app/queryClient";
import { useServices } from "@/app/services";
import { assetIdFromUrl } from "./courseBlocks";

export function useCourses(enabled = true) {
  const { api } = useServices();
  return useQuery({
    enabled,
    queryKey: queryKeys.courseList,
    queryFn: () => unwrap(api.GET("/api/v1/courses/")),
    // Progress changes while the person takes a course elsewhere in the app.
    staleTime: 0,
  });
}

export function useCourse(courseId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.course(courseId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/courses/{course_id}/", { params: { path: { course_id: courseId } } }),
      ),
    staleTime: 0,
  });
}

/** The level word for `CourseSummary.level` (an open set: an empty or unknown one shows nothing). */
export function courseLevel(level: string, t: TFunction): string | null {
  switch (level) {
    case "intro":
      return t("courses.level.intro");
    case "advanced":
      return t("courses.level.advanced");
    case "deep":
      return t("courses.level.deep");
    default:
      return null;
  }
}

/** Whether an error is the platform's „courses are off“ (`403 courses_disabled`). */
export function isCoursesDisabled(error: unknown): boolean {
  return isApiError(error) && error.code === "courses_disabled";
}

/** Where the answers typed in a course are kept until they are handed in (`app/drafts.tsx`). */
const courseDrafts = (courseId: string) => `course/${courseId}/`;

/** Beginning the course, resuming the run or (`retake`) starting a finished one again. */
export function useStartCourse(courseId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const drafts = useDrafts();
  return useMutation({
    mutationFn: (retake: boolean): Promise<CourseDetail> =>
      unwrap(
        api.POST("/api/v1/courses/{course_id}/enrollment/", {
          params: { path: { course_id: courseId } },
          body: retake ? { retake: true } : {},
        }),
      ),
    onSuccess: (course, retake) => {
      if (retake) drafts.forget(courseDrafts(courseId));
      queryClient.setQueryData(queryKeys.course(courseId), course);
      void queryClient.invalidateQueries({ queryKey: queryKeys.courseList });
    },
  });
}

/** Whether an error is `409 course_nothing_to_switch`: there is no run in progress on an older version. */
export function isNothingToSwitch(error: unknown): boolean {
  return isApiError(error) && error.code === "course_nothing_to_switch";
}

/**
 * Moving the run in progress to the newer version (`switchCourseVersion`);
 * the platform decides what carries over (`CourseView.switch` counts it in
 * advance). When there is nothing to move (the run changed elsewhere), the
 * course is read again, so the page shows how the run stands.
 */
export function useSwitchCourseVersion(courseId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (): Promise<CourseDetail> =>
      unwrap(
        api.POST("/api/v1/courses/{course_id}/version/", {
          params: { path: { course_id: courseId } },
        }),
      ),
    onSuccess: (course) => {
      queryClient.setQueryData(queryKeys.course(courseId), course);
      void queryClient.invalidateQueries({ queryKey: queryKeys.courseList });
    },
    onError: (error) => {
      if (isNothingToSwitch(error)) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.course(courseId) });
      }
    },
  });
}

/**
 * A step. Fetching one is a visit on the platform, so it is read once per
 * opening: no refetch on focus or remount, dropped when the step closes.
 */
export function useCourseStep(courseId: string, stepId: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: queryKeys.courseStep(courseId, stepId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/courses/{course_id}/steps/{step_id}/", {
          params: { path: { course_id: courseId, step_id: stepId } },
        }),
      ),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

/**
 * The answer to a block: what the person is typing, kept as a draft until it
 * is handed in, else what they handed in last. The server grades an answer
 * handed in; its verdict comes with the step's data (`block.state`). A block
 * that rests (`resting`) takes no answer and keeps no draft.
 */
export function useBlockAnswer(
  courseId: string,
  stepId: string,
  block: CourseQuizBlock | CourseEssayBlock,
  resting: boolean,
) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const blockId = block.id;
  const drafts = useDrafts();
  const draftId = `${courseDrafts(courseId)}${stepId}/${blockId}`;
  const [draft, setDraft] = useDraft(draftId);
  useEffect(() => {
    if (resting) setDraft(undefined);
  }, [resting, setDraft]);

  // The same answer handed in again after a lost reply is the same attempt: it
  // keeps its key, gets the first verdict and costs nothing more. Another
  // answer is a new attempt.
  const unanswered = useRef<{ answer: string; key: string } | null>(null);
  const attemptKey = (answer: CourseAnswer): string => {
    const text = JSON.stringify(answer);
    if (unanswered.current?.answer !== text) {
      unanswered.current = { answer: text, key: crypto.randomUUID() };
    }
    return unanswered.current.key;
  };

  const mutationKey = ["course-answer", courseId, stepId, blockId];
  const handIn = useMutation({
    mutationKey,
    mutationFn: async (answer: CourseAnswer): Promise<CourseVerdict> =>
      (
        await unwrap(
          api.POST("/api/v1/courses/{course_id}/steps/{step_id}/blocks/{block_id}/answer/", {
            params: {
              path: { course_id: courseId, step_id: stepId, block_id: blockId },
              header: { "Idempotency-Key": attemptKey(answer) },
            },
            body: { answer },
          }),
        )
      ).verdict,
    ...retryWhileAtWork,
    onSuccess: (verdict, answer) => {
      unanswered.current = null;
      drafts.handedIn(draftId, answer);
      // The step on screen carries the new state, so a pending mark clears and
      // a reopened block shows its verdict; the course's progress is stale now.
      queryClient.setQueryData<CourseStep>(queryKeys.courseStep(courseId, stepId), (old) =>
        old === undefined
          ? old
          : {
              ...old,
              blocks: old.blocks.map((each) =>
                each.id === blockId ? { ...each, state: { answer, verdict } } : each,
              ),
            },
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.course(courseId) });
    },
  });
  // Also true for an answer handed in before the person left the step and came back.
  const grading = useIsMutating({ mutationKey }) > 0;
  // `variables`: what was just handed in, until the step's data carries it.
  const value = (resting ? undefined : draft) ?? handIn.variables ?? block.state?.answer;
  return { value, change: setDraft, handIn, grading };
}

/** Going on from a step with the options picked in its choice blocks. */
export function useAdvanceCourse(courseId: string, stepId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (picks: Record<string, string>): Promise<CourseAdvance> =>
      unwrap(
        api.POST("/api/v1/courses/{course_id}/steps/{step_id}/next/", {
          params: { path: { course_id: courseId, step_id: stepId } },
          body: { picks },
        }),
      ),
    onSuccess: (advance) => {
      // `course` says how the run stands now, at the end too.
      queryClient.setQueryData<CourseDetail>(queryKeys.course(courseId), {
        success: true,
        ...advance.course,
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.courseList });
    },
  });
}

/**
 * A course file (image, video) as an object URL, or null while it loads or
 * when it cannot be shown. The bytes come through the platform client like
 * every other request; the URL is revoked when the file leaves the screen.
 * `enabled` false waits (a video loads when the person asks for it).
 */
export function useCourseMediaUrl(
  courseId: string,
  mediaUrl: string | null | undefined,
  enabled = true,
): { url: string | null; failed: boolean; loading: boolean } {
  const { api } = useServices();
  const assetId = assetIdFromUrl(mediaUrl);
  const media = useQuery({
    enabled: enabled && assetId !== null,
    queryKey: queryKeys.courseMedia(courseId, assetId ?? ""),
    queryFn: async () => {
      const { data, response } = await api.GET("/api/v1/courses/{course_id}/media/{asset_id}", {
        params: { path: { course_id: courseId, asset_id: assetId ?? "" } },
        parseAs: "blob",
      });
      if (!response.ok || data === undefined) throw new Error(`media ${response.status}`);
      return data as Blob;
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (media.data === undefined || typeof URL.createObjectURL !== "function") return;
    const created = URL.createObjectURL(media.data);
    setUrl(created);
    return () => {
      URL.revokeObjectURL(created);
      setUrl(null);
    };
  }, [media.data]);
  return { url, failed: media.isError, loading: media.isFetching };
}

/** The person's results page (`getCourseResults`), read when they ask for it. */
export function useCourseResults(courseId: string, enabled: boolean) {
  const { api } = useServices();
  return useQuery({
    enabled,
    queryKey: queryKeys.courseResults(courseId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/courses/{course_id}/results/", {
          params: { path: { course_id: courseId } },
        }),
      ),
    staleTime: 0,
  });
}

/** Whether the course offers the „Lernende“ view to this person now (`learners_available`). */
export function learnersAvailable(course: CourseDetail): boolean {
  return course.learners_available === true;
}

/** Whether the course offers „Mein Lernweg“ to this person now (`learning_path_available`). */
export function learningPathAvailable(course: CourseDetail): boolean {
  return course.learning_path_available === true;
}

/**
 * The other learners of the course (`getCourseLearners`). Opening the list
 * counts as having read the notice that others see the person's name, so the
 * course is read again afterwards.
 */
export function useCourseLearners(courseId: string, enabled: boolean) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useQuery({
    enabled,
    queryKey: queryKeys.courseLearners(courseId),
    queryFn: async () => {
      const learners = await unwrap(
        api.GET("/api/v1/courses/{course_id}/learners/", {
          params: { path: { course_id: courseId } },
        }),
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.course(courseId) });
      return learners;
    },
    staleTime: 0,
  });
}

/** „Mich ausblenden“ and „Wieder anzeigen“: the platform answers the list as the person sees it now. */
export function useSetLearnersVisibility(courseId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (hidden: boolean): Promise<CourseLearners> =>
      unwrap(
        api.POST("/api/v1/courses/{course_id}/learners/visibility/", {
          params: { path: { course_id: courseId } },
          body: { hidden },
        }),
      ),
    onSuccess: (learners) => {
      queryClient.setQueryData(queryKeys.courseLearners(courseId), learners);
      void queryClient.invalidateQueries({ queryKey: queryKeys.course(courseId) });
    },
  });
}

/** The notice that others see the person's name: „Verstanden“ (`hide` false) or „Mich ausblenden“. */
export function useAnswerLearnersNotice(courseId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (hide: boolean): Promise<CourseDetail> =>
      unwrap(
        api.POST("/api/v1/courses/{course_id}/learners/notice/", {
          params: { path: { course_id: courseId } },
          body: { hide },
        }),
      ),
    onSuccess: (course, hide) => {
      queryClient.setQueryData(queryKeys.course(courseId), course);
      if (hide)
        void queryClient.invalidateQueries({ queryKey: queryKeys.courseLearners(courseId) });
    },
  });
}

/** „Mein Lernweg“ (`getCourseLearningPath`): read each time the view opens. */
export function useCourseLearningPath(courseId: string, enabled: boolean) {
  const { api } = useServices();
  return useQuery({
    enabled,
    queryKey: queryKeys.courseLearningPath(courseId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/courses/{course_id}/learning-path/", {
          params: { path: { course_id: courseId } },
        }),
      ),
    staleTime: 0,
  });
}

/** What „Fortschritt zurücksetzen“ removes and keeps (`getCourseReset`), read when the person asks. */
export function useCourseResetReach(courseId: string, enabled: boolean) {
  const { api } = useServices();
  return useQuery({
    enabled,
    queryKey: queryKeys.courseReset(courseId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/courses/{course_id}/reset/", {
          params: { path: { course_id: courseId } },
        }),
      ),
    staleTime: 0,
    gcTime: 0,
  });
}

/** Begin the course again, clearing the person's progress (`resetCourseProgress`). */
export function useResetCourseProgress(courseId: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const drafts = useDrafts();
  return useMutation({
    mutationFn: (): Promise<CourseDetail> =>
      unwrap(
        api.POST("/api/v1/courses/{course_id}/reset/", {
          params: { path: { course_id: courseId } },
        }),
      ),
    onSuccess: (course) => {
      drafts.forget(courseDrafts(courseId));
      queryClient.setQueryData(queryKeys.course(courseId), course);
      void queryClient.invalidateQueries({ queryKey: queryKeys.courseList });
      void queryClient.invalidateQueries({ queryKey: queryKeys.courseResults(courseId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.courseLearningPath(courseId) });
    },
    onError: (error) => {
      // Nothing under way any more (it changed elsewhere): read how the run stands.
      if (isNothingToReset(error)) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.course(courseId) });
      }
    },
  });
}

/** Whether an error is `409 course_nothing_to_reset`: no run is under way any more. */
export function isNothingToReset(error: unknown): boolean {
  return isApiError(error) && error.code === "course_nothing_to_reset";
}

/**
 * A language code as its own name in that language („de“ → „Deutsch“), the
 * way the web's chip words it; null for no code or one the runtime does not
 * know.
 */
export function languageName(code: string): string | null {
  if (code.trim() === "") return null;
  try {
    const name = new Intl.DisplayNames([code], { type: "language" }).of(code);
    if (name === undefined || name === code) return null;
    return name.charAt(0).toLocaleUpperCase(code) + name.slice(1);
  } catch {
    return null;
  }
}

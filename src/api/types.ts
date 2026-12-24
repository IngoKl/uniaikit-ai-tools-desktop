/**
 * Friendly names for the contract's schemas.
 *
 * Everything here is derived from `generated/schema.ts`, which
 * `npm run contract:gen` writes from `contract/openapi.yaml`. Never edit
 * the generated file; change the contract and regenerate.
 */
import type { components, paths } from "./generated/schema";

type Schemas = components["schemas"];

export type ApiPaths = paths;

export type ClientConfig = Schemas["ClientConfig"];
/** `ClientConfig.features`: an open set of switches; a missing one counts as off. */
export type ClientFeatures = ClientConfig["features"];
/** The switches the contract names (without the open set's index signature). */
export type FeatureSwitch = keyof {
  [K in keyof ClientFeatures as string extends K ? never : K]: ClientFeatures[K];
};
export type Me = Schemas["Me"];
export type Device = Schemas["Device"];

export type Icon = Schemas["Icon"];
export type Activity = Schemas["Activity"];
export type Category = Schemas["Category"];
export type Tool = Schemas["Tool"];
export type Risk = Schemas["Risk"];
/** The meeting recorder's tools and limits. */
export type MeetingRecorder = Schemas["MeetingRecorder"];
export type ToolInput = Schemas["ToolInput"];
export type Field = Schemas["Field"];
export type ChatMaterial = Schemas["ChatMaterial"];
export type ToolPage = Schemas["ToolPage"];

export type Run = Schemas["Run"];
export type RunKind = Schemas["RunKind"];
export type RunStatus = Schemas["RunStatus"];
export type RunResult = Schemas["RunResult"];
export type ResultFile = Schemas["ResultFile"];
export type RunPage = Schemas["RunPage"];

export type RunEventStatus = Schemas["RunEventStatus"];
export type RunEventNotice = Schemas["RunEventNotice"];
export type RunEventReasoning = Schemas["RunEventReasoning"];
export type RunEventDelta = Schemas["RunEventDelta"];
export type RunEventActivity = Schemas["RunEventActivity"];
export type RunEventResult = Schemas["RunEventResult"];
export type RunEventError = Schemas["RunEventError"];
export type RunEventDone = Schemas["RunEventDone"];
export type RunEventToolRequest = Schemas["RunEventToolRequest"];
export type RunEventApprovalRequest = Schemas["RunEventApprovalRequest"];
export type RunEventTiming = Schemas["RunEventTiming"];
export type ProposalCard = Schemas["ProposalCard"];
export type LocalFolder = Schemas["LocalFolder"];

/** Every run event this client understands. Unknown types are dropped by the reader. */
export type RunEvent =
  | RunEventStatus
  | RunEventNotice
  | RunEventReasoning
  | RunEventDelta
  | RunEventActivity
  | RunEventResult
  | RunEventError
  | RunEventDone
  | RunEventToolRequest
  | RunEventApprovalRequest
  | RunEventTiming;

export type RunEventType = RunEvent["type"];

// The editor (tag `editor`).
export type WritingHelp = Schemas["WritingHelp"];
export type PlatformFolder = Schemas["Folder"];
export type FolderEntry = Schemas["FolderEntry"];
export type FolderTree = Schemas["FolderTree"];
export type FolderFile = Schemas["FolderFile"];

export type Chatbot = Schemas["Chatbot"];
export type Conversation = Schemas["Conversation"];
export type Message = Schemas["Message"];

// Assistants (tag `assistants`): turns, cards, Nib.
export type AssistantTurnRequest = Schemas["AssistantTurnRequest"];
export type AssistantResult = Schemas["AssistantResult"];
export type AssistantProposal = Schemas["AssistantProposal"];
export type AssistantActivity = Schemas["AssistantActivity"];
export type ProposalDecision = Schemas["ProposalDecision"];
export type ProposalDecided = Schemas["ProposalDecided"];
export type NibProfile = Schemas["NibProfile"];
export type NibSettingsUpdate = Schemas["NibSettingsUpdate"];
export type NibMemory = Schemas["NibMemory"];
export type NibMemoryList = Schemas["NibMemoryList"];
export type NibMemoriesDeleted = Schemas["NibMemoriesDeleted"];
// The Lernbegleitung (tag `assistants`).
/** Nib's appointment reminders (`listUpcomingAppointments`); read by the core, mocked here. */
export type UpcomingAppointments = Schemas["UpcomingAppointments"];
export type LearningAssistantState = Schemas["LearningAssistantState"];
export type LearningThread = Schemas["LearningThread"];
export type LearningOverview = Schemas["LearningOverview"];
export type LearningProject = Schemas["LearningProject"];
export type LearningUpcoming = Schemas["LearningUpcoming"];
export type PlannedStudySession = Schemas["PlannedStudySession"];
export type LearningMessage = Schemas["LearningMessage"];
export type LearningMessagePage = Schemas["LearningMessagePage"];
export type StudySession = Schemas["StudySession"];
export type StudySessions = Schemas["StudySessions"];
export type LogStudySessionRequest = Schemas["LogStudySessionRequest"];
export type LearningSettingsUpdate = Schemas["LearningSettingsUpdate"];
export type CheckinRequest = Schemas["CheckinRequest"];

export type ErrorBody = Schemas["Error"];

export type InboxMessage = Schemas["InboxMessage"];
export type InboxTarget = Schemas["InboxTarget"];
export type InboxKind = Schemas["InboxKind"];
export type InboxPage = Schemas["InboxPage"];
export type InboxSummary = Schemas["InboxSummary"];

// The App Builder's apps (tag `apps`).
export type BuilderApp = Schemas["App"];
export type AppPage = Schemas["AppPage"];

// Flashcards (tag `flashcards`).
export type FlashcardCounts = Schemas["FlashcardCounts"];
export type FlashcardDeck = Schemas["FlashcardDeck"];
export type FlashcardSide = Schemas["FlashcardSide"];
export type FlashcardPreview = Schemas["FlashcardPreview"];
export type FlashcardItem = Schemas["FlashcardItem"];
export type FlashcardSession = Schemas["FlashcardSession"];
export type FlashcardForecastDay = Schemas["FlashcardForecastDay"];
export type FlashcardTodayItem = Schemas["FlashcardTodayItem"];
export type FlashcardToday = Schemas["FlashcardToday"];
export type FlashcardRated = Schemas["FlashcardRated"];
export type FlashcardAssistAnswer = Schemas["FlashcardAssistAnswer"];
/** The person's own rating: 1 Nochmal, 2 Schwer, 3 Gut, 4 Einfach. */
export type FlashcardRatingValue = 1 | 2 | 3 | 4;
/** `FlashcardAssistRequest.mode` is an open set; these are the ones the app offers. */
export type FlashcardAssistMode = "explain" | "mnemonic" | "example" | "check_answer";

// Courses (tag `courses`): taken in the app, authored on the web.
export type CourseSummary = Schemas["CourseSummary"];
export type CourseEnrollment = Schemas["CourseEnrollment"];
export type CourseView = Schemas["CourseView"];
export type CourseDetail = Schemas["CourseDetail"];
export type CourseSwitch = Schemas["CourseSwitch"];
export type CourseDeck = Schemas["CourseDeck"];
export type CourseLesson = Schemas["CourseLesson"];
export type CourseOutlineStep = Schemas["CourseOutlineStep"];
export type CourseCompletion = Schemas["CourseCompletion"];
export type CourseStep = Schemas["CourseStep"];
export type CourseBlock = Schemas["CourseBlock"];
export type CourseBlockState = Schemas["CourseBlockState"];
/** A string, a boolean, a list of ids or a map of gap id to text, by block kind and quiz subtype. */
export type CourseAnswer = Schemas["CourseAnswer"];
export type CourseTextBlock = Schemas["CourseTextBlock"];
export type CourseImageBlock = Schemas["CourseImageBlock"];
export type CourseVideoBlock = Schemas["CourseVideoBlock"];
export type CourseCaptionTrack = Schemas["CourseCaptionTrack"];
export type CourseCalloutBlock = Schemas["CourseCalloutBlock"];
export type CourseQuizBlock = Schemas["CourseQuizBlock"];
export type CourseQuizData = Schemas["CourseQuizData"];
export type CourseQuizGap = Schemas["CourseQuizGap"];
export type CourseQuizOption = Schemas["CourseQuizOption"];
export type CourseChoiceBlock = Schemas["CourseChoiceBlock"];
export type CourseEssayBlock = Schemas["CourseEssayBlock"];
export type CourseFlashcardsBlock = Schemas["CourseFlashcardsBlock"];
export type CourseOtherBlock = Schemas["CourseOtherBlock"];
export type CourseVerdict = Schemas["CourseVerdict"];
export type CourseAdvance = Schemas["CourseAdvance"];
export type CourseResults = Schemas["CourseResults"];
export type CourseResultRow = Schemas["CourseResultRow"];
export type CourseLearners = Schemas["CourseLearners"];
export type CourseLearner = Schemas["CourseLearner"];
export type CourseLearningPath = Schemas["CourseLearningPath"];
export type CoursePathLesson = Schemas["CoursePathLesson"];
export type CoursePathStep = Schemas["CoursePathStep"];
export type CoursePathGroup = Schemas["CoursePathGroup"];
export type CoursePathLine = Schemas["CoursePathLine"];
export type CourseReset = Schemas["CourseReset"];
export type CourseResetReach = Schemas["CourseResetReach"];

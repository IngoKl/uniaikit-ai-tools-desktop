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
export type Me = Schemas["Me"];
export type Device = Schemas["Device"];

export type Icon = Schemas["Icon"];
export type Category = Schemas["Category"];
export type Tool = Schemas["Tool"];
export type ToolInput = Schemas["ToolInput"];
export type Field = Schemas["Field"];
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
  | RunEventApprovalRequest;

export type RunEventType = RunEvent["type"];

export type Chatbot = Schemas["Chatbot"];
export type Conversation = Schemas["Conversation"];
export type Message = Schemas["Message"];

export type ErrorBody = Schemas["Error"];

/**
 * Starts a tool run (`POST /api/v1/runs/`) and follows it. When the view goes
 * away, only the reading ends: the upload is let through, the run continues
 * on the server and shows up in Verlauf.
 */
import { useCallback } from "react";
import { unwrap } from "@/api/client";
import { useServices } from "@/app/services";
import { useStreamedRun } from "./useStreamedRun";

export type RunSource = "tool_page" | "quick_bar" | "editor" | "meeting_recorder";

/** A file of a run and the named slot it is sent in; `null` for a tool without slots. */
export interface RunFile {
  slot: string | null;
  file: File;
}

export interface ToolRunInput {
  toolId: string;
  text: string;
  fields: Record<string, unknown>;
  files: readonly RunFile[];
  source: RunSource;
}

/**
 * Builds the multipart body of `POST /api/v1/runs/` (contract: `CreateRunForm`).
 * A tool with slots takes its files only as `files[<slot>]`; the plain
 * `files` part is for a tool without any.
 */
export function buildRunForm(input: ToolRunInput): FormData {
  const form = new FormData();
  form.set("tool_id", input.toolId);
  form.set("source", input.source);
  if (input.text.trim() !== "") form.set("text", input.text);
  form.set("fields", new Blob([JSON.stringify(input.fields)], { type: "application/json" }));
  for (const { slot, file } of input.files) {
    form.append(slot === null ? "files" : `files[${slot}]`, file, file.name);
  }
  return form;
}

export function useToolRun() {
  const { api } = useServices();
  const { start: startRun, ...run } = useStreamedRun();

  const start = useCallback(
    (input: ToolRunInput) =>
      startRun(
        async (signal) =>
          (
            await unwrap(
              api.POST("/api/v1/runs/", {
                params: { header: { "Idempotency-Key": crypto.randomUUID() } },
                body: { tool_id: input.toolId },
                bodySerializer: () => buildRunForm(input),
                signal,
              }),
            )
          ).run,
      ),
    [api, startRun],
  );

  return { ...run, start };
}

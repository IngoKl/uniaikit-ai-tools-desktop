/**
 * „Als Datei speichern“ for a run's result.
 *
 * Markdown is always offered and written from the result text. The server
 * may also offer rendered files (`RunResult.files`, e.g. .docx and .pdf);
 * those are downloaded with the person's token and written unchanged. The
 * app never converts formats itself (docs/architecture.md, „What Lives Where“).
 *
 * A picture run (`RunResult.kind` `image`) has no Markdown to write: each
 * picture is saved on its own, as the server kept it.
 */
import type { TFunction } from "i18next";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { apiErrorFromResponse } from "@/api/errors";
import type { ResultFile, RunResult } from "@/api/types";
import { useServices } from "@/app/services";
import type { SavedFile, SaveFormat } from "@/platform/bridge";

export const MARKDOWN_EXTENSION = "md";

/** `Bericht.DOCX` → `docx`; `""` without an extension. */
export function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot <= 0 ? "" : filename.slice(dot + 1).toLowerCase();
}

function formatLabel(t: TFunction, extension: string): string {
  switch (extension) {
    case MARKDOWN_EXTENSION:
      return t("save.formats.md");
    case "docx":
      return t("save.formats.docx");
    case "pdf":
      return t("save.formats.pdf");
    case "png":
      return t("save.formats.png");
    case "jpg":
    case "jpeg":
      return t("save.formats.jpeg");
    case "webp":
      return t("save.formats.webp");
    default:
      return extension.toUpperCase();
  }
}

/** Markdown first, then each type the server rendered, once each. */
export function saveFormats(t: TFunction, result: RunResult): SaveFormat[] {
  const extensions = [MARKDOWN_EXTENSION];
  for (const file of result.files) {
    const extension = extensionOf(file.filename);
    if (/^[a-z0-9]{1,8}$/.test(extension) && !extensions.includes(extension)) {
      extensions.push(extension);
    }
  }
  return extensions.map((extension) => ({ extension, label: formatLabel(t, extension) }));
}

/** Whether a result is pictures (`kind` is an open set: anything else is text). */
export function isPictureResult(result: RunResult): boolean {
  return result.kind === "image" && result.files.length > 0;
}

/** `Bild.png` → `Bild`. */
export function baseNameOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot <= 0 ? filename : filename.slice(0, dot);
}

/** The bytes of a result file, downloaded with the person's token. */
export function useResultFileBytes() {
  const { http, appInfo } = useServices();
  return useCallback(
    async (file: ResultFile, signal?: AbortSignal): Promise<Uint8Array> => {
      const response = await http(
        new Request(new URL(file.url, `${appInfo.platformUrl}/`), signal ? { signal } : {}),
      );
      if (!response.ok) throw await apiErrorFromResponse(response);
      return new Uint8Array(await response.arrayBuffer());
    },
    [http, appInfo.platformUrl],
  );
}

/** Asks where to save one picture of a run and writes it. `null` when the person cancels. */
export function useSavePicture() {
  const { t } = useTranslation();
  const { bridge } = useServices();
  const bytesOf = useResultFileBytes();
  return useCallback(
    async (file: ResultFile): Promise<SavedFile | null> => {
      const extension = extensionOf(file.filename);
      const formats = [{ extension, label: formatLabel(t, extension) }];
      const target = await bridge.files.chooseSaveTarget(baseNameOf(file.filename), formats);
      if (target === null) return null;
      return bridge.files.write(target, await bytesOf(file));
    },
    [bridge, t, bytesOf],
  );
}

/** Asks where to save a result and writes it. `null` when the person cancels. */
export function useSaveResult() {
  const { t } = useTranslation();
  const { bridge } = useServices();
  const fileBytes = useResultFileBytes();

  const bytesFor = useCallback(
    async (result: RunResult, extension: string): Promise<Uint8Array> => {
      const file = result.files.find((candidate) => extensionOf(candidate.filename) === extension);
      if (extension === MARKDOWN_EXTENSION || file === undefined) {
        return new TextEncoder().encode(result.markdown);
      }
      return fileBytes(file);
    },
    [fileBytes],
  );

  return useCallback(
    async (result: RunResult, fallbackName: string): Promise<SavedFile | null> => {
      const name = result.suggested_filename?.trim() || fallbackName;
      const target = await bridge.files.chooseSaveTarget(name, saveFormats(t, result));
      if (target === null) return null;
      return bridge.files.write(target, await bytesFor(result, target.extension));
    },
    [bridge, t, bytesFor],
  );
}

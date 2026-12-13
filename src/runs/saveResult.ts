/**
 * „Als Datei speichern“ for a run's result.
 *
 * Markdown is always offered and written from the result text. The server
 * may also offer rendered files (`RunResult.files`, e.g. .docx and .pdf);
 * those are downloaded with the person's token and written unchanged. The
 * app never converts formats itself (docs/architecture.md, „What lives where“).
 */
import type { TFunction } from "i18next";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { apiErrorFromResponse } from "@/api/errors";
import type { RunResult } from "@/api/types";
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

/** Asks where to save a result and writes it. `null` when the person cancels. */
export function useSaveResult() {
  const { t } = useTranslation();
  const { bridge, http, appInfo } = useServices();

  const bytesFor = useCallback(
    async (result: RunResult, extension: string): Promise<Uint8Array> => {
      const file = result.files.find((candidate) => extensionOf(candidate.filename) === extension);
      if (extension === MARKDOWN_EXTENSION || file === undefined) {
        return new TextEncoder().encode(result.markdown);
      }
      const response = await http(new Request(new URL(file.url, `${appInfo.platformUrl}/`)));
      if (!response.ok) throw await apiErrorFromResponse(response);
      return new Uint8Array(await response.arrayBuffer());
    },
    [http, appInfo.platformUrl],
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

/** How a document is named, in its tab and wherever the app speaks of it. */
import type { TFunction } from "i18next";
import type { EditorDocument } from "./session";

export function documentTitle(t: TFunction, doc: EditorDocument): string {
  return doc.source.kind === "scratch" ? t("editor.scratch") : doc.title;
}

/** Where the document lives. */
export function sourceLine(t: TFunction, doc: EditorDocument): string {
  switch (doc.source.kind) {
    case "scratch":
      return t("editor.source.scratch");
    case "local":
      return t("editor.source.local");
    case "platform":
      return t("editor.source.platform", { folder: doc.source.folderName, path: doc.source.path });
  }
}

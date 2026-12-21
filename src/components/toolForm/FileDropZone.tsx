/**
 * File input with drag and drop. A file the tool cannot take (type, size,
 * count) is refused at the drop or pick with an inline alert naming it.
 *
 * The Tauri window has `dragDropEnabled: false`, so dropped files arrive as
 * normal HTML `File` objects here. The app reads only files the person picks
 * or drops (docs/architecture.md, „Security Notes“).
 */
import { Button, makeStyles, mergeClasses, Text, tokens } from "@fluentui/react-components";
import { AttachRegular, DismissRegular, DocumentRegular } from "@fluentui/react-icons";
import { type DragEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FilesDataLine } from "@/components/FilesDataLine";
import { formatBytes } from "@/lib/format";
import { fileKey, screenFiles } from "./dropRules";
import { FileRefusals, useRefusals } from "./FileRefusals";

const useStyles = makeStyles({
  zone: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: tokens.spacingVerticalS,
    padding: tokens.spacingVerticalL,
    border: `${tokens.strokeWidthThick} dashed ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground2,
    margin: 0,
    minWidth: 0,
  },
  // `float` moves the legend inside the box instead of onto its border.
  legend: { float: "left", width: "100%", padding: 0, textAlign: "center" },
  active: {
    border: `${tokens.strokeWidthThick} dashed ${tokens.colorBrandStroke1}`,
    backgroundColor: tokens.colorBrandBackground2,
  },
  dataLine: { textAlign: "center" },
  list: { listStyle: "none", margin: 0, padding: 0, width: "100%" },
  item: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS },
  name: { flexGrow: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
});

export interface FileDropZoneProps {
  files: readonly File[];
  extensions: readonly string[];
  maxCount: number;
  /** The largest file the platform takes, when it says. */
  maxBytes?: number | undefined;
  onChange: (files: File[]) => void;
  /** One document, named by the caller: the texts say „Datei“ instead of „Dateien“. */
  single?: boolean;
}

export function FileDropZone({
  files,
  extensions,
  maxCount,
  maxBytes,
  onChange,
  single = false,
}: FileDropZoneProps) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const { refusals, refuse, clear } = useRefusals();

  // What cannot be used is refused here, with its name and reason, not at submit.
  const add = (incoming: FileList | null) => {
    if (incoming === null || incoming.length === 0) return;
    const result = screenFiles(files, incoming, { extensions, maxCount, maxBytes });
    refuse(result.refused);
    if (result.files.length !== files.length || result.files.some((f, i) => f !== files[i])) {
      onChange(result.files);
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    add(event.dataTransfer.files);
  };

  return (
    <fieldset
      className={mergeClasses(styles.zone, dragging && styles.active)}
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <legend className={styles.legend}>
        <Text>{t(single ? "form.dropFile" : "form.dropFiles")}</Text>
      </legend>
      <Text size={200}>
        {maxBytes === undefined
          ? t("form.acceptedTypes", { types: extensions.join(", ") })
          : t("form.acceptedTypesAndSize", {
              types: extensions.join(", "),
              size: formatBytes(maxBytes, i18n.language),
            })}
      </Text>
      <FilesDataLine className={styles.dataLine} />
      <Button icon={<AttachRegular />} onClick={() => inputRef.current?.click()}>
        {t(single ? "form.chooseFile" : "form.chooseFiles")}
      </Button>
      <input
        ref={inputRef}
        type="file"
        hidden
        multiple={maxCount > 1}
        accept={extensions.join(",")}
        aria-label={t(single ? "form.chooseFile" : "form.chooseFiles")}
        onChange={(event) => {
          add(event.target.files);
          event.target.value = "";
        }}
      />
      <FileRefusals refusals={refusals} />
      {files.length > 0 && (
        <ul className={styles.list} aria-label={t("form.files")}>
          {files.map((file) => (
            <li key={fileKey(file)} className={styles.item}>
              <DocumentRegular aria-hidden />
              <Text className={styles.name}>{file.name}</Text>
              <Button
                appearance="subtle"
                size="small"
                icon={<DismissRegular />}
                aria-label={t("form.removeFile", { name: file.name })}
                onClick={() => {
                  clear();
                  onChange(files.filter((other) => other !== file));
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

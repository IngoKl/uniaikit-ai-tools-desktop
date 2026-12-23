/**
 * Writing a message: text, attachments (picked, or dropped anywhere on the
 * conversation) and Senden. Enter sends, Shift+Enter starts a new line.
 * While an answer streams, Senden waits. A chat turn cannot be stopped: the
 * platform stores and charges it as on the web (contract: `cancelRun`).
 */
import {
  Button,
  Caption1,
  makeStyles,
  mergeClasses,
  Text,
  Textarea,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { AttachRegular, DismissRegular, DocumentRegular, SendRegular } from "@fluentui/react-icons";
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { FilesDataLine } from "@/components/FilesDataLine";
import { fileKey } from "@/components/toolForm/dropRules";
import { FileRefusals, type Refusals } from "@/components/toolForm/FileRefusals";
import { totalTooLargeText } from "@/lib/errorMessage";
import { formatBytes } from "@/lib/format";
import { type AttachmentProblem, type AttachmentRules, attachmentProblems } from "./chats";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    padding: tokens.spacingHorizontalM,
    borderRadius: tokens.borderRadiusXLarge,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: SURFACE_GRAIN,
  },
  dragging: {
    border: `${tokens.strokeWidthThick} dashed ${tokens.colorBrandStroke1}`,
    backgroundColor: tokens.colorBrandBackground2,
  },
  textarea: { width: "100%" },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    "& > button": { flexShrink: 0 },
  },
  grow: { flexGrow: 1, minWidth: 0, color: tokens.colorNeutralForeground3 },
  files: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
  },
  file: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    maxWidth: "280px",
    paddingLeft: tokens.spacingHorizontalS,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  fileName: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  problems: { margin: 0, paddingLeft: tokens.spacingHorizontalL },
  problem: { color: tokens.colorPaletteRedForeground1 },
});

export interface ComposerProps {
  botName: string;
  text: string;
  files: readonly File[];
  onTextChange: (text: string) => void;
  /** The person removed an attachment. */
  onFilesChange: (files: File[]) => void;
  /** Files picked with the button; the pane screens them like dropped ones. */
  onAddFiles?: (files: Iterable<File>) => void;
  /** What the last pick or drop refused, with the reasons. */
  refusals?: Refusals;
  /** `null` when the chatbot takes no files. */
  rules: AttachmentRules | null;
  /** An answer is being sent or streamed. */
  busy: boolean;
  dragging: boolean;
  onSend: () => void;
  /** A change moves the focus into the message box (e.g. from an approval card that went away). */
  focusKey?: number;
}

const NO_REFUSALS: Refusals = { round: 0, items: [] };

export function Composer({
  botName,
  text,
  files,
  onTextChange,
  onFilesChange,
  onAddFiles,
  refusals = NO_REFUSALS,
  rules,
  busy,
  dragging,
  onSend,
  focusKey = 0,
}: ComposerProps) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const hintId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focusKey > 0) textRef.current?.focus();
  }, [focusKey]);
  const problems = rules === null ? [] : attachmentProblems(files, rules, text);
  const canSend = !busy && text.trim() !== "" && problems.length === 0;

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (canSend) onSend();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  const problemText = (problem: AttachmentProblem): string => {
    switch (problem.kind) {
      case "file_type":
        return t("form.fileType", { file: problem.file });
      case "file_too_large":
        return t("form.fileTooLarge", {
          file: problem.file,
          size: formatBytes(problem.maxBytes, i18n.language),
        });
      case "too_many_files":
        return t("form.tooManyFiles", { count: problem.max });
      case "total_too_large":
        return totalTooLargeText(t, problem, i18n.language);
    }
  };

  return (
    <form className={mergeClasses(styles.root, dragging && styles.dragging)} onSubmit={submit}>
      {files.length > 0 && (
        <ul className={styles.files} aria-label={t("chats.composer.attachments")}>
          {files.map((file) => (
            <li key={fileKey(file)} className={styles.file}>
              <DocumentRegular aria-hidden />
              <Text size={200} className={styles.fileName}>
                {file.name}
              </Text>
              <Button
                appearance="subtle"
                size="small"
                icon={<DismissRegular />}
                aria-label={t("chats.composer.remove", { name: file.name })}
                onClick={() => onFilesChange(files.filter((other) => other !== file))}
              />
            </li>
          ))}
        </ul>
      )}
      <FileRefusals refusals={refusals} />
      {problems.length > 0 && (
        <ul className={styles.problems} role="alert">
          {problems.map((problem) => (
            <li key={problemText(problem)} className={styles.problem}>
              <Caption1>{problemText(problem)}</Caption1>
            </li>
          ))}
        </ul>
      )}
      <Textarea
        textarea={{ ref: textRef }}
        className={styles.textarea}
        value={text}
        onChange={(_, data) => onTextChange(data.value)}
        onKeyDown={onKeyDown}
        aria-label={t("chats.composer.label", { name: botName })}
        aria-describedby={hintId}
        placeholder={t("chats.composer.placeholder")}
        resize="vertical"
        appearance="filled-lighter"
      />
      <div className={styles.row}>
        {rules !== null && (
          <>
            <Tooltip
              content={t("chats.composer.allowed", { types: rules.extensions.join(", ") })}
              relationship="description"
            >
              <Button
                appearance="subtle"
                icon={<AttachRegular />}
                aria-label={t("chats.composer.attach")}
                onClick={() => inputRef.current?.click()}
              />
            </Tooltip>
            <input
              ref={inputRef}
              type="file"
              hidden
              multiple={rules.maxCount > 1}
              accept={rules.extensions.join(",")}
              aria-label={t("chats.composer.attach")}
              onChange={(event) => {
                if (event.target.files) onAddFiles?.(event.target.files);
                event.target.value = "";
              }}
            />
          </>
        )}
        <Caption1 id={hintId} className={styles.grow}>
          {dragging ? t("chats.composer.dropHere") : t("chats.composer.hint")}
        </Caption1>
        <Button
          type="submit"
          appearance="primary"
          icon={<SendRegular />}
          disabledFocusable={!canSend}
        >
          {t("chats.composer.send")}
        </Button>
      </div>
      {rules !== null && <FilesDataLine />}
    </form>
  );
}

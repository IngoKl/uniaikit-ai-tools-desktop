/**
 * The start of a chat with a material chatbot: the documents it works with
 * (a file per slot, or text pasted into the slot) and its settings, as the
 * platform's chatbot page asks for them. The chat is stored when the person
 * starts it; their first message follows in the open chat.
 *
 * The files are the ones the person picks here; nothing on the PC is read
 * otherwise. What a slot takes (types, size, length) comes from the
 * chatbot, the platform checks again.
 */
import {
  Body1,
  Button,
  Field as FluentField,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Spinner,
  Textarea,
  tokens,
} from "@fluentui/react-components";
import { ChatRegular } from "@fluentui/react-icons";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { useClientConfig } from "@/auth/session";
import { FileDropZone } from "@/components/toolForm/FileDropZone";
import { type FieldValues, initialValues, isUnanswered } from "@/components/toolForm/model";
import { SchemaField } from "@/components/toolForm/ToolForm";
import { errorMessage, totalTooLargeText } from "@/lib/errorMessage";
import { maxContentBytes, totalProblem } from "@/lib/uploadLimits";
import { type MaterialChatbot, useStartMaterialChat } from "./chats";

const useStyles = makeStyles({
  form: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL,
    maxWidth: "820px",
    overflowY: "auto",
    // In a short window the view scrolls instead of squeezing the form away.
    minHeight: "240px",
    // Room for focus outlines at the edges.
    padding: tokens.spacingHorizontalXXS,
  },
  lead: { color: tokens.colorNeutralForeground3 },
  slot: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    border: "none",
    margin: 0,
    padding: 0,
    minWidth: 0,
  },
  legend: {
    padding: 0,
    marginBottom: tokens.spacingVerticalXS,
    fontWeight: tokens.fontWeightSemibold,
  },
  hint: { color: tokens.colorNeutralForeground3 },
  actions: { display: "flex", gap: tokens.spacingHorizontalS },
});

export function MaterialStart({
  bot,
  onCreated,
}: {
  bot: MaterialChatbot;
  onCreated: (conversationId: string) => void;
}) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const config = useClientConfig();
  const { material } = bot;
  const start = useStartMaterialChat(onCreated);

  const [files, setFiles] = useState<Record<string, File>>({});
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [values, setValues] = useState<FieldValues>(() => initialValues(material.fields));
  const [showProblems, setShowProblems] = useState(false);

  // The smaller of the chatbot's own limit and the platform's.
  const maxBytes = Math.min(
    material.max_file_bytes,
    config.data?.upload.max_file_bytes ?? Infinity,
  );
  const isMissing = (slot: { name: string; required: boolean }) =>
    slot.required && files[slot.name] === undefined && (texts[slot.name] ?? "").trim() === "";
  const requiredField = (name: string) =>
    material.fields.some((field) => field.name === name && isUnanswered(field, values[name]));
  // Every slot goes in one request; a slot with a file does not send its text.
  const tooLarge = totalProblem(
    Object.values(files),
    material.slots.map((slot) => (files[slot.name] ? "" : (texts[slot.name] ?? ""))).join(""),
    maxContentBytes(config.data?.upload),
  );
  const problem =
    tooLarge !== null ||
    material.slots.some(isMissing) ||
    material.fields.some((f) => requiredField(f.name));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (problem) {
      setShowProblems(true);
      return;
    }
    start.mutate({ chatbotId: bot.id, files, texts, fieldValues: values });
  };

  return (
    <form className={styles.form} onSubmit={submit} noValidate aria-label={bot.name}>
      <Body1 className={styles.lead}>{t("chats.material.lead", { name: bot.name })}</Body1>

      {material.slots.map((slot) => {
        const picked = files[slot.name];
        return (
          <fieldset key={slot.name} className={styles.slot}>
            <legend className={styles.legend}>
              {slot.label}
              {slot.required ? " *" : ""}
            </legend>
            {slot.help_text && <Body1 className={styles.hint}>{slot.help_text}</Body1>}
            <FileDropZone
              single
              files={picked === undefined ? [] : [picked]}
              extensions={material.extensions}
              maxCount={1}
              maxBytes={Number.isFinite(maxBytes) ? maxBytes : undefined}
              onChange={(next) =>
                setFiles((current) => {
                  const { [slot.name]: _removed, ...rest } = current;
                  return next[0] === undefined ? rest : { ...rest, [slot.name]: next[0] };
                })
              }
            />
            <FluentField
              label={t("chats.material.pasteLabel", { slot: slot.label })}
              validationMessage={
                showProblems && isMissing(slot) ? t("chats.material.missing") : null
              }
              validationState={showProblems && isMissing(slot) ? "error" : "none"}
            >
              <Textarea
                value={texts[slot.name] ?? ""}
                onChange={(_, data) =>
                  setTexts((current) => ({ ...current, [slot.name]: data.value }))
                }
                placeholder={t("chats.material.pastePlaceholder")}
                maxLength={material.max_chars}
                resize="vertical"
                rows={4}
                disabled={picked !== undefined}
              />
            </FluentField>
          </fieldset>
        );
      })}

      {material.fields.map((field) => (
        <SchemaField
          key={field.name}
          field={field}
          values={values}
          onChange={(name, value) => setValues((current) => ({ ...current, [name]: value }))}
          error={showProblems && requiredField(field.name) ? t("form.required") : undefined}
        />
      ))}

      {tooLarge !== null && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{totalTooLargeText(t, tooLarge, i18n.language)}</MessageBarBody>
        </MessageBar>
      )}
      {start.isError && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{errorMessage(t, start.error)}</MessageBarBody>
        </MessageBar>
      )}

      <div className={styles.actions}>
        <Button
          type="submit"
          appearance="primary"
          icon={start.isPending ? <Spinner size="tiny" /> : <ChatRegular />}
          disabledFocusable={start.isPending}
        >
          {start.isPending
            ? t("chats.material.starting")
            : (material.submit_label ?? t("chats.material.start"))}
        </Button>
      </div>
    </form>
  );
}

/**
 * An assistant's proposal card: one action the person runs („Ausführen“),
 * possibly after editing its fields or choosing a batch's rows, or rejects
 * („Ablehnen“). A destructive action asks once more. Once applied, the card
 * folds into one line with the server's message, a link and, while the
 * server allows it, „Rückgängig machen“. Modeled on the web's card
 * (`proposal-card.js`); every server or model string is plain text.
 *
 * The card's state lives on the proposal, which the caller keeps in its
 * transcript: `onChange` hands every new state back.
 */
import {
  Body1,
  Button,
  Caption1,
  Checkbox,
  Field,
  Input,
  makeStyles,
  mergeClasses,
  Select,
  Spinner,
  Subtitle2,
  Textarea,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowUndoRegular,
  CheckmarkCircleRegular,
  OpenRegular,
  WarningRegular,
} from "@fluentui/react-icons";
import { type ReactElement, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { useServices } from "@/app/services";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useOpenExternal } from "@/components/OpenLink";
import {
  type CardProposal,
  canUndo,
  instanceLink,
  isDecidable,
  type ProposalField,
} from "./answer";
import { afterDecision, afterUndo, approvalBody, useDecideProposal } from "./decisions";
import { useUndoClock } from "./useUndoClock";

export const useCardStyles = makeStyles({
  card: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    padding: tokens.spacingHorizontalL,
    borderRadius: tokens.borderRadiusLarge,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: SURFACE_GRAIN,
    maxWidth: "640px",
  },
  destructive: {
    borderLeft: `${tokens.strokeWidthThickest} solid ${tokens.colorPaletteRedBorder2}`,
  },
  title: { margin: 0 },
  irreversible: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    color: tokens.colorPaletteRedForeground1,
  },
  summary: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  form: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS },
  rows: {
    border: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
  },
  actions: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  outcome: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
    ":focus-visible": { outline: `${tokens.strokeWidthThick} solid ${tokens.colorStrokeFocus2}` },
  },
  done: { color: tokens.colorPaletteGreenForeground1, flexShrink: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  error: { color: tokens.colorPaletteRedForeground1 },
});

function inputValue(field: ProposalField, value: unknown): string {
  if (value === null || value === undefined) return "";
  const raw = String(value);
  if (field.type === "date") return raw.slice(0, 10);
  if (field.type === "datetime") return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.exec(raw)?.[0] ?? "";
  return raw;
}

function FieldControl({
  field,
  value,
  disabled,
  onChange,
}: {
  field: ProposalField;
  value: unknown;
  disabled: boolean;
  onChange: (value: unknown) => void;
}) {
  if (field.type === "checkbox") {
    return (
      <Checkbox
        label={field.label}
        checked={value === true}
        disabled={disabled}
        onChange={(_, data) => onChange(data.checked === true)}
      />
    );
  }
  const maxLength = field.maxLength ?? undefined;
  let control: ReactElement;
  if (field.type === "textarea") {
    control = (
      <Textarea
        value={inputValue(field, value)}
        disabled={disabled}
        resize="vertical"
        rows={4}
        maxLength={maxLength}
        onChange={(_, data) => onChange(data.value)}
      />
    );
  } else if (field.type === "select") {
    control = (
      <Select
        value={inputValue(field, value)}
        disabled={disabled}
        onChange={(_, data) => onChange(data.value)}
      >
        {field.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    );
  } else {
    const type =
      field.type === "datetime" ? "datetime-local" : field.type === "date" ? "date" : "text";
    control = (
      <Input
        type={type}
        value={inputValue(field, value)}
        disabled={disabled}
        maxLength={maxLength}
        onChange={(_, data) => onChange(data.value)}
      />
    );
  }
  return (
    <Field
      label={field.label}
      required={field.required}
      {...(field.help !== "" && { hint: field.help })}
    >
      {control}
    </Field>
  );
}

export function ProposalCard({
  proposal,
  onChange,
  disabled = false,
  headingLevel = 3,
}: {
  proposal: CardProposal;
  onChange: (next: CardProposal) => void;
  /** A turn is running: deciding waits. */
  disabled?: boolean;
  /** The title's heading level, one below the heading the card sits under. */
  headingLevel?: 2 | 3 | 4;
}) {
  const styles = useCardStyles();
  const { t } = useTranslation();
  const { appInfo } = useServices();
  const openLink = useOpenExternal();
  const decide = useDecideProposal();
  const titleId = useId();
  const outcomeRef = useRef<HTMLDivElement>(null);
  const approveId = useId();
  const [confirming, setConfirming] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [focusOutcome, setFocusOutcome] = useState(false);
  const now = useUndoClock(proposal.outcome?.undoUntil ?? null);
  // The latest card, for answers that arrive after the person edited it.
  const latest = useRef(proposal);
  latest.current = proposal;

  useEffect(() => {
    if (focusOutcome) {
      outcomeRef.current?.focus();
      setFocusOutcome(false);
    }
  }, [focusOutcome]);

  const sending = proposal.state === "sending";
  const editable = isDecidable(proposal) && !disabled;
  const title = proposal.title || t("assistants.proposal.title");

  const send = async (decision: "approve" | "reject") => {
    const current = latest.current;
    if (!isDecidable(current)) return;
    if (decision === "approve" && current.rows !== null && current.selected.length === 0) {
      onChange({ ...current, state: "failed", notice: t("assistants.proposal.pickRows") });
      return;
    }
    onChange({ ...current, state: "sending", notice: "" });
    const body = decision === "approve" ? approvalBody(current) : { decision };
    let next: CardProposal;
    try {
      next = afterDecision(t, current, { ok: await decide(current.id, body) });
    } catch (error) {
      next = afterDecision(t, current, { error });
    }
    onChange(next);
    if (next.state !== "failed") setFocusOutcome(true);
  };

  const undo = async () => {
    const current = latest.current;
    if (current.state !== "applied" || undoing) return;
    setUndoing(true);
    let result: ReturnType<typeof afterUndo<CardProposal>>;
    try {
      result = afterUndo(t, current, { ok: await decide(current.id, { decision: "undo" }) });
    } catch (error) {
      result = afterUndo(t, current, { error });
    }
    setUndoing(false);
    const state = result.undone ? "undone" : result.closed ? "closed" : current.state;
    onChange({ ...result.item, state });
    setFocusOutcome(true);
  };

  if (proposal.state !== "pending" && proposal.state !== "failed" && proposal.state !== "sending") {
    const message = {
      applied: proposal.outcome?.message || t("assistants.proposal.applied"),
      dismissed: t("assistants.proposal.dismissed"),
      undone: t("assistants.proposal.undone"),
      closed: t("assistants.proposal.closed"),
    }[proposal.state];
    // Platform-produced: opened only on the instance.
    const link =
      proposal.state === "applied"
        ? instanceLink(proposal.outcome?.link, appInfo.platformUrl)
        : null;
    const undoable =
      proposal.state === "applied" && canUndo(proposal.outcome?.undoUntil ?? null, now);
    return (
      <article className={styles.card} aria-label={title}>
        <div ref={outcomeRef} tabIndex={-1} className={styles.outcome} role="status">
          {proposal.state === "applied" && (
            <CheckmarkCircleRegular className={styles.done} aria-hidden />
          )}
          <Body1>
            {proposal.state === "applied" ? t("assistants.proposal.doneTitle", { title }) : title}
            {" – "}
            {message}
          </Body1>
        </div>
        {(link !== null || undoable) && (
          <div className={styles.actions}>
            {link !== null && (
              <Button
                size="small"
                appearance="subtle"
                icon={<OpenRegular />}
                onClick={() => openLink(link)}
              >
                {t("assistants.proposal.open")}
              </Button>
            )}
            {undoable && (
              <Button
                size="small"
                icon={undoing ? <Spinner size="tiny" /> : <ArrowUndoRegular />}
                disabledFocusable={undoing}
                onClick={() => void undo()}
              >
                {t("assistants.proposal.undo")}
              </Button>
            )}
          </div>
        )}
        {proposal.notice !== "" && (
          <Caption1 role="alert" className={styles.error}>
            {proposal.notice}
          </Caption1>
        )}
      </article>
    );
  }

  return (
    <article
      className={mergeClasses(styles.card, proposal.destructive && styles.destructive)}
      aria-labelledby={titleId}
      aria-busy={sending}
    >
      <Subtitle2 as={`h${headingLevel}`} id={titleId} className={styles.title}>
        {title}
      </Subtitle2>
      {proposal.destructive && (
        <Caption1 className={styles.irreversible}>
          <WarningRegular aria-hidden />
          {t("assistants.proposal.irreversible")}
        </Caption1>
      )}
      {proposal.summary !== "" && <Body1 className={styles.summary}>{proposal.summary}</Body1>}
      {proposal.before !== null && (
        <Body1>
          {t("assistants.proposal.before")} <del>{proposal.before.value}</del>
          <span aria-hidden> → </span>
          {t("assistants.proposal.after")}{" "}
          <ins>{String(proposal.values[proposal.before.field] ?? "")}</ins>
        </Body1>
      )}
      <form
        className={styles.form}
        autoComplete="off"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (proposal.destructive) setConfirming(true);
          else void send("approve");
        }}
      >
        {proposal.fields.map((field) => (
          <FieldControl
            key={field.name}
            field={field}
            value={proposal.values[field.name]}
            disabled={!editable || sending}
            onChange={(value) =>
              onChange({ ...proposal, values: { ...proposal.values, [field.name]: value } })
            }
          />
        ))}
        {proposal.rows !== null && proposal.rows.length > 0 && (
          <fieldset className={styles.rows}>
            <legend>
              <Body1>{t("assistants.proposal.rows")}</Body1>
            </legend>
            {proposal.rows.map((row) => (
              <Checkbox
                key={row.key}
                label={row.label}
                checked={proposal.selected.includes(row.key)}
                disabled={!editable || sending}
                onChange={(_, data) =>
                  onChange({
                    ...proposal,
                    selected:
                      data.checked === true
                        ? [...proposal.selected, row.key]
                        : proposal.selected.filter((key) => key !== row.key),
                  })
                }
              />
            ))}
          </fieldset>
        )}
        {proposal.notice !== "" && (
          <Caption1 role="alert" className={styles.error}>
            {proposal.notice}
          </Caption1>
        )}
        <div className={styles.actions}>
          <Button
            id={approveId}
            type="submit"
            appearance="primary"
            disabledFocusable={!editable || sending}
            {...(sending && { icon: <Spinner size="tiny" /> })}
          >
            {sending
              ? proposal.slow
                ? t("assistants.proposal.sendingSlow")
                : t("assistants.proposal.sending")
              : t("assistants.proposal.approve")}
          </Button>
          <Button disabledFocusable={!editable || sending} onClick={() => void send("reject")}>
            {t("assistants.proposal.reject")}
          </Button>
        </div>
      </form>
      <ConfirmDialog
        open={confirming}
        title={t("assistants.proposal.confirmTitle")}
        text={t("assistants.proposal.confirmText", { title, summary: proposal.summary })}
        confirmLabel={t("assistants.proposal.approve")}
        // After „Ausführen“ the card folds into its outcome line.
        returnFocusTo={() => document.getElementById(approveId) ?? outcomeRef.current}
        onClose={() => setConfirming(false)}
        onConfirm={() => void send("approve")}
      />
    </article>
  );
}

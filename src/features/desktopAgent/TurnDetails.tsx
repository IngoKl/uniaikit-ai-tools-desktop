/**
 * The pill's Details of a finished Nibdive turn, in one region that scrolls
 * (focusable, so a long log scrolls with the keyboard): the outcome, where
 * the time went (the platform's `timing` event, numbers only; worded and
 * laid out here) and the numbered step log, with a line repeated in a row
 * folded into one („… (7×)“). Step lines are plain text.
 */
import {
  Caption1,
  makeStyles,
  mergeClasses,
  Subtitle2,
  Text,
  tokens,
} from "@fluentui/react-components";
import { type Ref, useId, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { MarkdownView } from "@/components/MarkdownView";
import type { RunState } from "@/runs/runState";
import { foldSteps, formatDuration } from "./stepLog";

const useStyles = makeStyles({
  region: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    overscrollBehavior: "contain",
    userSelect: "text",
    paddingTop: tokens.spacingVerticalXS,
    paddingRight: tokens.spacingHorizontalXS,
    borderRadius: tokens.borderRadiusMedium,
    ":focus-visible": {
      outlineWidth: tokens.strokeWidthThick,
      outlineStyle: "solid",
      outlineColor: tokens.colorStrokeFocus2,
    },
  },
  heading: { margin: 0 },
  part: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXS },
  outcome: { overflowWrap: "anywhere" },
  stats: {
    display: "grid",
    gridTemplateColumns: "1fr auto",
    columnGap: tokens.spacingHorizontalL,
    rowGap: tokens.spacingVerticalXXS,
    margin: 0,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground2,
  },
  statRow: { display: "contents" },
  label: { margin: 0, color: tokens.colorNeutralForeground2 },
  sub: { paddingLeft: tokens.spacingHorizontalM, color: tokens.colorNeutralForeground3 },
  value: { margin: 0, textAlign: "end", fontVariantNumeric: "tabular-nums" },
  strong: { fontWeight: tokens.fontWeightSemibold },
  steps: {
    margin: 0,
    paddingLeft: tokens.spacingHorizontalXXL,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXXS,
    overflowWrap: "anywhere",
  },
  count: { color: tokens.colorNeutralForeground3, whiteSpace: "nowrap" },
  muted: { color: tokens.colorNeutralForeground3 },
});

interface TurnDetailsProps {
  /** The sentence for a turn that ended without a result; `null` after success. */
  failure: string | null;
  summary: string | null;
  log: readonly string[];
  timing: RunState["timing"];
  /** The region, which takes the focus when the Details open. */
  ref?: Ref<HTMLElement>;
}

interface Stat {
  key: string;
  label: string;
  value: string;
  /** A part of the line above it, shown indented. */
  sub?: boolean;
  strong?: boolean;
}

export function TurnDetails({ failure, summary, log, timing, ref }: TurnDetailsProps) {
  const { t, i18n } = useTranslation();
  const styles = useStyles();
  const ids = useId();
  const outcomeId = `${ids}-outcome`;
  const timingId = `${ids}-timing`;
  const logId = `${ids}-log`;

  // A long turn has a few hundred lines; fold them once per change.
  const rows = useMemo(() => foldSteps(log), [log]);
  const stats = useMemo((): Stat[] => {
    if (timing === null) return [];
    const duration = (ms: number) => formatDuration(ms, i18n.language);
    const steps = timing.steps;
    const fast = timing.fast_steps ?? 0;
    const list: Stat[] = [
      {
        key: "total",
        label: t("desktopAgent.timing.total"),
        value: duration(timing.total_ms),
        strong: true,
      },
      {
        key: "steps",
        label: t("desktopAgent.timing.steps"),
        value: fast > 0 ? t("desktopAgent.timing.stepsFast", { steps, fast }) : String(steps),
      },
    ];
    if (timing.model_ms !== undefined && timing.device_ms !== undefined) {
      list.push(
        {
          key: "perStep",
          label: t("desktopAgent.timing.perStep"),
          value: duration(timing.model_ms + timing.device_ms),
        },
        {
          key: "model",
          label: t("desktopAgent.timing.model"),
          value: duration(timing.model_ms),
          sub: true,
        },
      );
      if (
        timing.pc_ms !== null &&
        timing.pc_ms !== undefined &&
        timing.transfer_ms !== null &&
        timing.transfer_ms !== undefined
      ) {
        list.push(
          {
            key: "pc",
            label: t("desktopAgent.timing.pc"),
            value: duration(timing.pc_ms),
            sub: true,
          },
          {
            key: "transfer",
            label: t("desktopAgent.timing.transfer"),
            value: duration(timing.transfer_ms),
            sub: true,
          },
        );
      } else {
        list.push({
          key: "device",
          label: t("desktopAgent.timing.pcAndTransfer"),
          value: duration(timing.device_ms),
          sub: true,
        });
      }
    }
    if (timing.confirm_ms !== undefined && timing.confirm_ms > 0) {
      list.push({
        key: "waiting",
        label: t("desktopAgent.timing.waiting"),
        value: duration(timing.confirm_ms),
      });
    }
    return list;
  }, [timing, t, i18n.language]);

  return (
    <section
      ref={ref}
      className={styles.region}
      aria-label={t("desktopAgent.detailsRegion")}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must be reachable by keyboard.
      tabIndex={0}
    >
      <section className={styles.part} aria-labelledby={outcomeId}>
        <Subtitle2 as="h2" className={styles.heading} id={outcomeId}>
          {t("desktopAgent.outcomeTitle")}
        </Subtitle2>
        <div className={styles.outcome}>
          {failure !== null ? (
            <Text>{failure}</Text>
          ) : summary !== null ? (
            <MarkdownView markdown={summary} />
          ) : (
            <Text>{t("desktopAgent.doneNoSummary")}</Text>
          )}
        </div>
      </section>

      {stats.length > 0 && (
        <section className={styles.part} aria-labelledby={timingId}>
          <Subtitle2 as="h2" className={styles.heading} id={timingId}>
            {t("desktopAgent.timingTitle")}
          </Subtitle2>
          <dl className={styles.stats}>
            {stats.map((stat) => (
              <div key={stat.key} className={styles.statRow}>
                <dt className={mergeClasses(styles.label, stat.sub && styles.sub)}>
                  <Caption1>{stat.label}</Caption1>
                </dt>
                <dd className={styles.value}>
                  <Caption1 className={stat.strong ? styles.strong : undefined}>
                    {stat.value}
                  </Caption1>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      <section className={styles.part} aria-labelledby={logId}>
        <Subtitle2 as="h2" className={styles.heading} id={logId}>
          {t("desktopAgent.detailsTitle")}
        </Subtitle2>
        {rows.length > 0 ? (
          <ol className={styles.steps}>
            {rows.map((row, index) => (
              // Rows have no id; a folded log only ever grows at its end.
              // biome-ignore lint/suspicious/noArrayIndexKey: the index is the row's place in the log.
              <li key={index}>
                <Text size={200}>{row.text}</Text>
                {row.count > 1 && (
                  <Text size={200} className={styles.count}>
                    {" "}
                    {t("desktopAgent.repeated", { times: row.count })}
                  </Text>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <Caption1 className={styles.muted}>{t("desktopAgent.noSteps")}</Caption1>
        )}
      </section>
    </section>
  );
}

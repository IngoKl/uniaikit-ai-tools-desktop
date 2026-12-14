/**
 * The quick bar: find a tool by typing, run it, take the result — over
 * whatever app the person is in. Esc hides the window; a run keeps going
 * and is there when it comes back (and in Verlauf, with a toast when it
 * finishes out of sight).
 */
import {
  Button,
  Caption1,
  Input,
  makeStyles,
  mergeClasses,
  Spinner,
  Subtitle2,
  Text,
  tokens,
} from "@fluentui/react-components";
import { ArrowLeftRegular, DismissRegular, SearchRegular } from "@fluentui/react-icons";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Tool } from "@/api/types";
import { useClientConfig } from "@/auth/session";
import { ErrorState } from "@/components/ErrorState";
import { RunResultView } from "@/components/RunResultView";
import { ToolIconChip } from "@/components/ToolIcon";
import { initialDraft } from "@/components/toolForm/model";
import { ToolForm } from "@/components/toolForm/ToolForm";
import { filterTools, useToolCatalog } from "@/features/tools/catalog";
import { runErrorMessage } from "@/lib/errorMessage";
import type { QuickBarWindow } from "@/platform/quickBar";
import { isRunActive } from "@/runs/runState";
import { useToolRun } from "@/runs/useToolRun";

/** The list shows this many matches; typing narrows it. */
const MAX_MATCHES = 50;

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    height: "100vh",
    boxSizing: "border-box",
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  bar: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  grow: { flexGrow: 1, minWidth: 0 },
  body: {
    flexGrow: 1,
    overflowY: "auto",
    padding: tokens.spacingHorizontalM,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
  },
  list: { display: "grid", gap: "2px" },
  option: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalM,
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalS}`,
    borderRadius: tokens.borderRadiusMedium,
    cursor: "pointer",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  active: {
    backgroundColor: tokens.colorNeutralBackground1Selected,
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Selected },
  },
  optionText: { display: "flex", flexDirection: "column", minWidth: 0 },
  ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  muted: { color: tokens.colorNeutralForeground3 },
  footer: {
    padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalM}`,
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    color: tokens.colorNeutralForeground3,
  },
});

export function QuickBar({ window }: { window: QuickBarWindow }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [tool, setTool] = useState<Tool | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Each time the shortcut brings the window up, typing goes to the search.
  useEffect(() => window.onShown(() => searchRef.current?.focus()), [window]);

  const onKeyDown = (event: KeyboardEvent) => {
    // A dropdown or menu that handled Esc itself keeps the window open.
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      void window.hide();
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc anywhere in the window hides it.
    <div className={styles.root} onKeyDown={onKeyDown}>
      <div className={styles.bar}>
        {tool !== null && (
          <Button
            appearance="subtle"
            icon={<ArrowLeftRegular />}
            aria-label={t("quickBar.back")}
            title={t("quickBar.back")}
            onClick={() => setTool(null)}
          />
        )}
        <Subtitle2 className={styles.grow}>{tool?.name ?? t("quickBar.title")}</Subtitle2>
        <Button
          appearance="subtle"
          icon={<DismissRegular />}
          aria-label={t("quickBar.close")}
          title={t("quickBar.close")}
          onClick={() => void window.hide()}
        />
      </div>
      {tool === null ? (
        <ToolSearch searchRef={searchRef} onPick={setTool} />
      ) : (
        <QuickRunner key={tool.id} tool={tool} />
      )}
    </div>
  );
}

function ToolSearch({
  searchRef,
  onPick,
}: {
  searchRef: React.RefObject<HTMLInputElement | null>;
  onPick: (tool: Tool) => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const catalog = useToolCatalog();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const hintId = useId();

  const matches = useMemo(
    () =>
      catalog.data
        ? filterTools(catalog.data.tools, { query, category: null }).slice(0, MAX_MATCHES)
        : [],
    [catalog.data, query],
  );
  const current = Math.min(active, Math.max(matches.length - 1, 0));
  const optionId = (index: number) => `${listId}-${index}`;

  useEffect(() => {
    document.getElementById(optionId(current))?.scrollIntoView({ block: "nearest" });
  });

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (matches.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((current + step + matches.length) % matches.length);
    } else if (event.key === "Enter") {
      const picked = matches[current];
      if (picked !== undefined) {
        event.preventDefault();
        onPick(picked);
      }
    }
  };

  return (
    <>
      <div className={styles.body}>
        <Input
          input={{ ref: searchRef }}
          // The window exists to type into this field.
          autoFocus
          contentBefore={<SearchRegular />}
          placeholder={t("quickBar.search")}
          aria-label={t("quickBar.searchLabel")}
          role="combobox"
          aria-expanded={matches.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={matches.length > 0 ? optionId(current) : undefined}
          aria-describedby={hintId}
          value={query}
          onChange={(_, data) => {
            setQuery(data.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        {catalog.isPending && <Spinner label={t("app.loading")} />}
        {catalog.isError && (
          <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />
        )}
        {catalog.isSuccess && matches.length === 0 && (
          <Text role="status">{t("quickBar.empty")}</Text>
        )}
        <div id={listId} role="listbox" aria-label={t("quickBar.results")} className={styles.list}>
          {matches.map((tool, index) => (
            // Picked with the mouse here, with the keyboard from the search field.
            // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard selection runs through the combobox.
            <div
              key={tool.id}
              id={optionId(index)}
              role="option"
              tabIndex={-1}
              aria-selected={index === current}
              className={mergeClasses(styles.option, index === current && styles.active)}
              onMouseMove={() => index !== current && setActive(index)}
              onClick={() => onPick(tool)}
            >
              <ToolIconChip icon={tool.icon} />
              <span className={styles.optionText}>
                <Text weight="semibold" className={styles.ellipsis}>
                  {tool.name}
                </Text>
                <Caption1 className={mergeClasses(styles.muted, styles.ellipsis)}>
                  {tool.description}
                </Caption1>
              </span>
            </div>
          ))}
        </div>
      </div>
      <Caption1 id={hintId} className={styles.footer}>
        {t("quickBar.hint")}
      </Caption1>
    </>
  );
}

function QuickRunner({ tool }: { tool: Tool }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const config = useClientConfig();
  const [draft, setDraft] = useState(() => initialDraft(tool, undefined));
  const run = useToolRun();

  return (
    <div className={styles.body}>
      {tool.description && <Caption1 className={styles.muted}>{tool.description}</Caption1>}
      <ToolForm
        tool={tool}
        draft={draft}
        onDraftChange={setDraft}
        running={isRunActive(run.state.phase)}
        maxFileBytes={config.data?.upload.max_file_bytes}
        onRun={(current) =>
          void run.start({
            toolId: tool.id,
            text: current.text,
            fields: current.values,
            files: current.files,
            source: "quick_bar",
          })
        }
        onCancel={() => void run.cancel()}
      />
      <RunResultView
        state={run.state}
        errorText={runErrorMessage(t, run.state.error)}
        fileName={tool.name}
      />
    </div>
  );
}

/**
 * One question before everything that ends the editor's documents: signing
 * out, another instance, an update and „Beenden“ in the tray
 * (docs/architecture.md#text-editor). It names what is unsaved and lets the
 * person save, leave it or stay; with nothing unsaved nobody is asked.
 *
 * It sits above the sign-in, like the documents, so it can ask on every
 * screen. „Nicht speichern“ drops nothing by itself: what the person leaves
 * for does.
 */
import {
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  makeStyles,
  Spinner,
  Text,
  tokens,
} from "@fluentui/react-components";
import { SaveRegular } from "@fluentui/react-icons";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/services";
import { useSignOut } from "@/auth/session";
import { useReturnFocus } from "@/components/useReturnFocus";
import { documentErrorMessage } from "@/lib/errorMessage";
import { documentTitle, sourceLine } from "./documentLabels";
import { type EditorDocument, unsavedDocuments, useEditorSession } from "./session";
import { excerpt } from "./writingHelp";

const useStyles = makeStyles({
  content: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalM },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
  },
  item: { display: "flex", flexDirection: "column", overflowWrap: "anywhere" },
  source: { color: tokens.colorNeutralForeground3 },
  problem: { color: tokens.colorPaletteRedForeground1 },
});

export type WayOut = "signOut" | "switchInstance" | "update" | "quit";

interface Guard {
  /** Asks when something is unsaved; resolves whether to go on. */
  mayLeave: (wayOut: WayOut) => Promise<boolean>;
  forget: () => void;
}

const GuardContext = createContext<Guard | null>(null);

export function UnsavedGuard({ children }: { children: ReactNode }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { bridge } = useServices();
  const session = useEditorSession();
  const { forget } = session;
  // An answered question keeps its way out, for the title while the dialog closes.
  const [{ wayOut, answer }, setQuestion] = useState<{
    wayOut: WayOut;
    answer: ((goOn: boolean) => void) | null;
  }>({ wayOut: "quit", answer: null });
  const [saving, setSaving] = useState(false);
  const [padError, setPadError] = useState<unknown>(null);
  const textId = useId();
  const unsaved = unsavedDocuments(session.docs);
  const anyUnsaved = unsaved.length > 0;
  const open = answer !== null && anyUnsaved;
  const now = useRef({ anyUnsaved, open });
  now.current = { anyUnsaved, open };
  useReturnFocus(open);

  const mayLeave = useCallback(async (to: WayOut) => {
    if (!now.current.anyUnsaved) return true;
    return new Promise<boolean>((resolve) => {
      setPadError(null);
      setQuestion({ wayOut: to, answer: resolve });
    });
  }, []);
  const settle = useCallback(
    (goOn: boolean) => {
      answer?.(goOn);
      setQuestion((question) => ({ ...question, answer: null }));
    },
    [answer],
  );
  // Everything is saved by now: on with it.
  useEffect(() => {
    if (answer !== null && !anyUnsaved) settle(true);
  }, [answer, anyUnsaved, settle]);
  // Another way out takes the place of the one asked about.
  useEffect(() => () => answer?.(false), [answer]);

  useEffect(() => {
    void bridge.events.setUnsaved(anyUnsaved);
    if (!anyUnsaved) return;
    // Loading the page anew (F5) drops the documents, too; there the
    // browser asks with its own words.
    const keep = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", keep);
    return () => window.removeEventListener("beforeunload", keep);
  }, [bridge, anyUnsaved]);

  useEffect(
    () =>
      bridge.events.onQuitRequested(async () => {
        // Said once more, so the core knows that the question got here.
        void bridge.events.setUnsaved(now.current.anyUnsaved);
        if (await mayLeave("quit")) await bridge.events.quit();
      }),
    [bridge, mayLeave],
  );

  const saveAll = async () => {
    setSaving(true);
    setPadError(null);
    for (const { id, source } of unsaved) {
      if (source.kind === "scratch") await session.saveAsLocal(id).catch(setPadError);
      else if (!(await session.save(id))) session.activate(id);
      // „Abbrechen“ since: the rest stays as it is.
      if (!now.current.open) break;
    }
    setSaving(false);
  };

  const problemOf = (doc: EditorDocument): unknown => {
    if (doc.source.kind === "scratch") return padError;
    return doc.status === "conflict" || doc.status === "error" ? doc.error : null;
  };

  const guard = useMemo<Guard>(() => ({ mayLeave, forget }), [mayLeave, forget]);

  return (
    <GuardContext.Provider value={guard}>
      {children}
      <Dialog
        open={open}
        onOpenChange={(_, data) => (data.open ? undefined : settle(false))}
        modalType="alert"
      >
        <DialogSurface aria-describedby={textId}>
          <DialogBody>
            <DialogTitle>{t(`editor.unsaved.title.${wayOut}`)}</DialogTitle>
            <DialogContent id={textId} className={styles.content}>
              <Text>{t("editor.unsaved.text")}</Text>
              <ul className={styles.list}>
                {unsaved.map((doc) => {
                  const problem = problemOf(doc);
                  return (
                    <li key={doc.id} className={styles.item}>
                      <Text weight="semibold">{documentTitle(t, doc)}</Text>
                      {problem === null ? (
                        <Caption1 className={styles.source}>
                          {doc.source.kind === "scratch" ? excerpt(doc.text) : sourceLine(t, doc)}
                        </Caption1>
                      ) : (
                        <Caption1 role="alert" className={styles.problem}>
                          {documentErrorMessage(t, problem)}
                        </Caption1>
                      )}
                    </li>
                  );
                })}
              </ul>
            </DialogContent>
            <DialogActions fluid>
              <Button
                appearance="primary"
                icon={saving ? <Spinner size="tiny" /> : <SaveRegular />}
                disabledFocusable={saving}
                onClick={() => void saveAll()}
              >
                {saving ? t("editor.status.saving") : t("editor.save")}
              </Button>
              <Button onClick={() => settle(true)}>{t("editor.unsaved.discard")}</Button>
              <Button onClick={() => settle(false)}>{t("assistants.cancel")}</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </GuardContext.Provider>
  );
}

function useGuard(): Guard {
  const guard = useContext(GuardContext);
  if (guard === null) throw new Error("useGuard outside UnsavedGuard");
  return guard;
}

/** Ask this before anything that ends the app or the session; `false` means the person stays. */
export function useMayLeave(): Guard["mayLeave"] {
  return useGuard().mayLeave;
}

/** „Abmelden“ wherever it is offered. */
export function useGuardedSignOut() {
  const { mayLeave, forget } = useGuard();
  const signOut = useSignOut();
  return {
    isPending: signOut.isPending,
    signOut: async () => {
      if (!(await mayLeave("signOut"))) return;
      // Signed out also when this fails; the sign-in view then says why.
      await signOut.mutateAsync().catch(() => {});
      forget();
    },
  };
}

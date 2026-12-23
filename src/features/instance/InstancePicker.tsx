/**
 * Choose a UniAiKit instance: type an address (or take a suggestion), check
 * it, see what answered, connect. Used at first start, on the sign-in screen
 * and in settings. Connecting restarts the app.
 */
import {
  Body1,
  Button,
  Caption1,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Spinner,
  Text,
  tokens,
} from "@fluentui/react-components";
import { CheckmarkCircleRegular, PlugConnectedRegular } from "@fluentui/react-icons";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { SURFACE_GRAIN } from "@/app/atmosphere";
import { visuallyHidden } from "@/components/visuallyHidden";
import { instanceErrorMessage } from "@/lib/errorMessage";
import type { InstanceBridge, InstanceCandidate } from "@/platform";
import { instanceHost } from "@/platform/instanceAddress";
import { SUGGESTED_INSTANCES } from "./suggestions";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  row: { display: "flex", gap: tokens.spacingHorizontalS, alignItems: "flex-end" },
  input: { flexGrow: 1 },
  suggestions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    border: "none",
    margin: 0,
    padding: 0,
    minWidth: 0,
  },
  legend: visuallyHidden,
  muted: { color: tokens.colorNeutralForeground3 },
  found: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    padding: tokens.spacingHorizontalL,
    borderRadius: tokens.borderRadiusLarge,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: SURFACE_GRAIN,
  },
  foundName: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS },
  foundIcon: { color: tokens.colorPaletteGreenForeground1, flexShrink: 0 },
  actions: { display: "flex", gap: tokens.spacingHorizontalS, flexWrap: "wrap" },
});

type Phase = "idle" | "checking" | "found" | "connecting";

export interface InstancePickerProps {
  instance: InstanceBridge;
  /** The instance in use, when switching; `null` at first start. */
  current?: { url: string; name: string } | null;
  onCancel?: () => void;
}

export function InstancePicker({ instance, current = null, onCancel }: InstancePickerProps) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [address, setAddress] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [candidate, setCandidate] = useState<InstanceCandidate | null>(null);
  const [error, setError] = useState<unknown>(null);

  const check = async (value: string) => {
    setPhase("checking");
    setCandidate(null);
    setError(null);
    try {
      setCandidate(await instance.probe(value));
      setPhase("found");
    } catch (failure) {
      setError(failure);
      setPhase("idle");
    }
  };

  const connect = async () => {
    if (candidate === null) return;
    setPhase("connecting");
    setError(null);
    try {
      // Restarts the app on success; resolves when it stays with the
      // current instance.
      await instance.select(candidate.url);
      onCancel?.();
      setPhase("found");
    } catch (failure) {
      setError(failure);
      setPhase("found");
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void check(address);
  };

  const busy = phase === "checking" || phase === "connecting";
  const isCurrent = candidate !== null && current !== null && candidate.url === current.url;

  return (
    <div className={styles.root}>
      <form className={styles.root} onSubmit={submit} noValidate>
        <div className={styles.row}>
          <Field
            className={styles.input}
            label={t("instance.address")}
            hint={t("instance.addressHint")}
          >
            <Input
              value={address}
              onChange={(_, data) => {
                setAddress(data.value);
                setCandidate(null);
                setError(null);
                if (phase === "found") setPhase("idle");
              }}
              placeholder={t("instance.placeholder")}
              inputMode="url"
              autoComplete="url"
              spellCheck={false}
              disabled={busy}
            />
          </Field>
        </div>
        {SUGGESTED_INSTANCES.length > 0 && (
          <fieldset className={styles.suggestions}>
            <legend className={styles.legend}>{t("instance.suggestions")}</legend>
            <Caption1 className={styles.muted} aria-hidden>
              {t("instance.suggestions")}:
            </Caption1>
            {SUGGESTED_INSTANCES.map((suggestion) => (
              <Button
                key={suggestion}
                size="small"
                shape="circular"
                appearance="outline"
                disabled={busy}
                onClick={() => {
                  setAddress(suggestion);
                  void check(suggestion);
                }}
              >
                {suggestion}
              </Button>
            ))}
          </fieldset>
        )}
        <div className={styles.actions}>
          <Button
            type="submit"
            appearance={phase === "found" ? "secondary" : "primary"}
            disabled={busy || address.trim() === ""}
          >
            {t("instance.check")}
          </Button>
          {onCancel && (
            <Button appearance="subtle" onClick={onCancel} disabled={phase === "connecting"}>
              {t("instance.cancel")}
            </Button>
          )}
        </div>
      </form>

      <div role="status" aria-live="polite">
        {phase === "checking" && (
          <Spinner size="tiny" label={t("instance.checking")} labelPosition="after" />
        )}
      </div>

      {error !== null && (
        <MessageBar intent="error" role="alert">
          <MessageBarBody>{instanceErrorMessage(t, error, candidate?.platformName)}</MessageBarBody>
        </MessageBar>
      )}

      {candidate !== null && (
        <section
          className={styles.found}
          aria-label={t("instance.found", { name: candidate.platformName })}
        >
          <div className={styles.foundName}>
            <CheckmarkCircleRegular className={styles.foundIcon} fontSize={20} aria-hidden />
            <Text weight="semibold">{t("instance.found", { name: candidate.platformName })}</Text>
          </div>
          <Caption1 className={styles.muted}>{instanceHost(candidate.url)}</Caption1>
          {candidate.desktopEnabled ? (
            <>
              <Body1>{t("auth.dataFlow", { platform: candidate.platformName })}</Body1>
              {current !== null && !isCurrent && (
                <Caption1 className={styles.muted}>
                  {t("instance.switchNote", { current: current.name })}
                </Caption1>
              )}
              <div className={styles.actions}>
                {phase === "connecting" ? (
                  <Spinner size="tiny" label={t("instance.connecting")} labelPosition="after" />
                ) : (
                  <Button
                    appearance="primary"
                    icon={<PlugConnectedRegular />}
                    onClick={() => void connect()}
                    disabled={isCurrent}
                  >
                    {t("instance.connect")}
                  </Button>
                )}
              </div>
            </>
          ) : (
            <MessageBar intent="warning">
              <MessageBarBody>
                {t("instance.errors.desktopDisabled", { name: candidate.platformName })}
              </MessageBarBody>
            </MessageBar>
          )}
        </section>
      )}
    </div>
  );
}

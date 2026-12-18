/**
 * Nib's menu on the desktop (a click on Nib, or Enter, Space, Arrow Down):
 * the chat, and Nib's timer (`src-tauri/src/nib_timer.rs`): presets and a
 * custom length while none runs, pause/resume and end while one does.
 * `TimerForm` asks for the custom length.
 */
import {
  Button,
  Field,
  Input,
  Menu,
  MenuDivider,
  MenuGroup,
  MenuGroupHeader,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  ChatRegular,
  PauseRegular,
  PlayRegular,
  StopRegular,
  TimerRegular,
} from "@fluentui/react-icons";
import { type FormEvent, type ReactElement, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { NIB_TIMER_MINUTES, type NibPetCountdown } from "@/platform/nibPet";

/** The menu's ready lengths, in minutes. */
export const TIMER_PRESETS = [5, 10, 25] as const;
const TARGET = "44px";

const useStyles = makeStyles({
  form: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    width: "100%",
    padding: tokens.spacingHorizontalM,
    boxSizing: "border-box",
    borderRadius: tokens.borderRadiusXLarge,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow8,
    fontFamily: tokens.fontFamilyBase,
  },
  buttons: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalS },
  button: { minHeight: TARGET, flexGrow: 1 },
});

export function NibMenu({
  open,
  onOpenChange,
  timer,
  trigger,
  onChat,
  onStart,
  onCustom,
  onPause,
  onResume,
  onStop,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Nib's timer while it runs or is paused. */
  timer: NibPetCountdown | null;
  trigger: ReactElement;
  onChat: () => void;
  onStart: (minutes: number) => void;
  onCustom: () => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Menu
      open={open}
      onOpenChange={(_, data) => onOpenChange(data.open)}
      positioning={{ position: "above", align: "center", offset: 4 }}
    >
      <MenuTrigger>{trigger}</MenuTrigger>
      <MenuPopover>
        <MenuList>
          <MenuItem icon={<ChatRegular />} onClick={onChat}>
            {t("nibPet.chat")}
          </MenuItem>
          <MenuDivider />
          {timer === null ? (
            <MenuGroup>
              <MenuGroupHeader>{t("nibPet.timerSet")}</MenuGroupHeader>
              {TIMER_PRESETS.map((minutes) => (
                <MenuItem key={minutes} icon={<TimerRegular />} onClick={() => onStart(minutes)}>
                  {t("nibPet.timerPreset", { count: minutes })}
                </MenuItem>
              ))}
              <MenuItem icon={<TimerRegular />} onClick={onCustom}>
                {t("nibPet.timerCustom")}
              </MenuItem>
            </MenuGroup>
          ) : (
            <>
              {timer.paused ? (
                <MenuItem icon={<PlayRegular />} onClick={onResume}>
                  {t("nibPet.timerResume")}
                </MenuItem>
              ) : (
                <MenuItem icon={<PauseRegular />} onClick={onPause}>
                  {t("nibPet.timerPause")}
                </MenuItem>
              )}
              <MenuItem icon={<StopRegular />} onClick={onStop}>
                {t("nibPet.timerStop")}
              </MenuItem>
            </>
          )}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

/** Whole minutes within Nib's timer's range, else `null`. */
export function parseMinutes(raw: string): number | null {
  if (!/^\s*\d+\s*$/.test(raw)) return null;
  const minutes = Number.parseInt(raw, 10);
  return minutes >= NIB_TIMER_MINUTES.min && minutes <= NIB_TIMER_MINUTES.max ? minutes : null;
}

/** The custom length: a number of minutes, started with Enter or the button. */
export function TimerForm({
  onStart,
  onCancel,
}: {
  onStart: (minutes: number) => void;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [value, setValue] = useState("15");
  const [invalid, setInvalid] = useState(false);
  const id = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const minutes = parseMinutes(value);
    if (minutes === null) setInvalid(true);
    else onStart(minutes);
  };
  return (
    <form
      className={styles.form}
      aria-label={t("nibPet.timerSet")}
      // Our own message instead of the web view's validation popup.
      noValidate
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          // Closes the form only, not a bubble behind it.
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <Field
        label={t("nibPet.timerMinutes", NIB_TIMER_MINUTES)}
        validationMessage={invalid ? t("nibPet.timerInvalid", NIB_TIMER_MINUTES) : null}
      >
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          min={NIB_TIMER_MINUTES.min}
          max={NIB_TIMER_MINUTES.max}
          step={1}
          value={value}
          // The person asked for this form: the focus goes where they type.
          autoFocus
          onChange={(_, data) => {
            setValue(data.value);
            setInvalid(false);
          }}
        />
      </Field>
      <div className={styles.buttons}>
        <Button className={styles.button} appearance="primary" type="submit">
          {t("nibPet.timerStart")}
        </Button>
        <Button className={styles.button} onClick={onCancel}>
          {t("nibPet.cancel")}
        </Button>
      </div>
    </form>
  );
}

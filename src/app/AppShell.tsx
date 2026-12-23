/**
 * The main window frame, modeled on the web app: a warm page carrying the
 * wordmark, credits and account on top, the navigation rail on the left and
 * the current view on a card surface. Below about 900 px the rail shows icons
 * only and names them in tooltips. Behind it all sit the page grain, a dot
 * grid and a soft glow (`atmosphere.ts`); a view arrives with the shared enter
 * motion.
 */
import {
  Avatar,
  Caption1,
  CounterBadge,
  Menu,
  MenuButton,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  makeStyles,
  mergeClasses,
  Tab,
  TabList,
  type TabProps,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  AppsRegular,
  BookOpenRegular,
  BotSparkleRegular,
  CardUiPortraitFlipRegular,
  ChatMultipleRegular,
  DocumentEditRegular,
  HatGraduationRegular,
  HistoryRegular,
  HomeRegular,
  MailInboxRegular,
  MicRecordRegular,
  SettingsRegular,
  SignOutRegular,
  SparkleRegular,
  WrenchRegular,
} from "@fluentui/react-icons";
import { Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { type ReactElement, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { FeatureSwitch } from "@/api/types";
import { useClientConfig, useMe } from "@/auth/session";
import { useSurfaceStyles } from "@/components/Surface";
import { useKiChatAvailable } from "@/features/chats/chats";
import { ChatSessionProvider } from "@/features/chats/session";
import { useDictationActivation } from "@/features/dictation/useDictation";
import { useGuardedSignOut } from "@/features/editor/UnsavedGuard";
import { useLearningName } from "@/features/learning/learning";
import { MeetingSessionProvider } from "@/features/meetings/session";
import { NibSessionProvider } from "@/features/nib/session";
import { TelemetryConsentDialog } from "@/features/telemetry/TelemetryConsentDialog";
import { useTelemetryReporter } from "@/features/telemetry/telemetry";
import { creditCount, formatBalance } from "@/lib/format";
import { useNavigateEvents, useUnreadCount } from "./appEvents";
import { PAGE_GRAIN, useAtmosphereStyles } from "./atmosphere";
import { KeptViewsProvider } from "./keptViews";
import { useMotionStyles } from "./motion";
import { fonts, useThemeMode } from "./theme";
import { useViewFocus } from "./viewFocus";

const NARROW_QUERY = "(max-width: 900px)";
const NARROW = `@media ${NARROW_QUERY}`;

const useStyles = makeStyles({
  root: {
    display: "grid",
    // Only the rail and the view scroll, never the window: it may be short, or zoomed in.
    gridTemplateRows: "auto minmax(0, 1fr)",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    columnGap: tokens.spacingHorizontalM,
    height: "100vh",
    overflow: "hidden",
    boxSizing: "border-box",
    padding: `0 ${tokens.spacingHorizontalM} ${tokens.spacingVerticalM} 0`,
    backgroundColor: tokens.colorNeutralBackground2,
    backgroundImage: PAGE_GRAIN,
    isolation: "isolate",
  },
  view: { height: "100%" },
  header: {
    gridColumn: "1 / 3",
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalM,
    padding: `${tokens.spacingVerticalS} 0 ${tokens.spacingVerticalS} ${tokens.spacingHorizontalL}`,
  },
  wordmark: {
    flexGrow: 1,
    fontFamily: fonts.logo,
    fontSize: "1.5rem",
    fontWeight: 600,
    letterSpacing: "-0.02em",
    fontVariationSettings: '"opsz" 28, "SOFT" 50',
    color: tokens.colorNeutralForeground1,
  },
  credits: {
    padding: `${tokens.spacingVerticalXXS} ${tokens.spacingHorizontalM}`,
    borderRadius: tokens.borderRadiusCircular,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground2,
  },
  rail: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "space-between",
    padding: `${tokens.spacingVerticalXXS} 0 ${tokens.spacingVerticalSNudge}`,
    minWidth: "184px",
    [NARROW]: { minWidth: "auto" },
  },
  label: { [NARROW]: { display: "none" } },
  // The groups scroll when they do not fit; Einstellungen below them stays in view.
  railGroups: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    overflowY: "auto",
    scrollbarWidth: "thin",
  },
  // Room for the focus ring at the edges.
  railPadding: { padding: `${tokens.spacingVerticalXXS} ${tokens.spacingHorizontalS}` },
  groupHeading: {
    padding: `0 ${tokens.spacingHorizontalM}`,
    color: tokens.colorNeutralForeground3,
    [NARROW]: { display: "none" },
  },
  // Beside the icon's corner in the narrow rail, which stays as wide as its icons.
  badge: {
    marginInlineStart: tokens.spacingHorizontalXS,
    [NARROW]: { position: "absolute", top: "2px", insetInlineEnd: "2px" },
  },
  main: {
    display: "block",
    minHeight: 0,
    overflowY: "auto",
    padding: tokens.spacingHorizontalXXXL,
    [NARROW]: {
      padding: `clamp(${tokens.spacingHorizontalM}, 4vw, ${tokens.spacingHorizontalXL})`,
    },
    // Fluent keeps a field as wide as 20 characters or its longest option, and tabs in one row.
    "& .fui-Field > *": { minWidth: 0 },
    "& textarea": { maxWidth: "100%" },
    "& [role='tablist']": { flexWrap: "wrap" },
    "& [role='tab']": { flexShrink: 1 },
    // In the smallest window at 200 % zoom some words are longer than their line, and some
    // badges need two.
    "@media (max-width: 480px)": {
      "& h1, & h2, & h3, & label": { overflowWrap: "anywhere" },
      "& .fui-Badge": { height: "auto" },
    },
  },
});

type NavKey =
  | "start"
  | "inbox"
  | "kiChat"
  | "chats"
  | "tools"
  | "editor"
  | "meetings"
  | "apps"
  | "flashcards"
  | "courses"
  | "history"
  | "nib"
  | "learning"
  | "settings";

interface NavItem {
  key: NavKey;
  to: string;
  icon: ReactElement;
}

const NAV: NavItem[] = [
  { key: "start", to: "/", icon: <HomeRegular /> },
  { key: "inbox", to: "/inbox", icon: <MailInboxRegular /> },
  { key: "kiChat", to: "/ki-chat", icon: <SparkleRegular /> },
  { key: "chats", to: "/chats", icon: <ChatMultipleRegular /> },
  { key: "tools", to: "/tools", icon: <WrenchRegular /> },
  { key: "editor", to: "/editor", icon: <DocumentEditRegular /> },
  { key: "meetings", to: "/meetings", icon: <MicRecordRegular /> },
  { key: "apps", to: "/apps", icon: <AppsRegular /> },
  { key: "history", to: "/history", icon: <HistoryRegular /> },
];
/** The second group, „Lernen“: each entry only while its switch is on. */
const LEARN: NavItem[] = [
  { key: "flashcards", to: "/karteikarten", icon: <CardUiPortraitFlipRegular /> },
  { key: "courses", to: "/kurse", icon: <BookOpenRegular /> },
];
/** The third group, „Assistenten“: each entry only while its switch is on. */
const ASSISTANTS: NavItem[] = [
  { key: "nib", to: "/nib", icon: <BotSparkleRegular /> },
  { key: "learning", to: "/lernen", icon: <HatGraduationRegular /> },
];
const SETTINGS: NavItem = { key: "settings", to: "/settings", icon: <SettingsRegular /> };
const ALL_NAV = [...NAV, ...LEARN, ...ASSISTANTS, SETTINGS];

/** The `ClientConfig.features` switch behind an entry; entries without one always show. */
const FEATURE: Partial<Record<NavKey, FeatureSwitch>> = {
  inbox: "inbox",
  apps: "apps",
  flashcards: "flashcards",
  courses: "courses",
  editor: "editor",
  meetings: "meeting_recorder",
  chats: "chats",
  nib: "nib",
  learning: "learning_assistant",
};

function currentKey(pathname: string): NavKey {
  const first = pathname.split("/")[1] ?? "";
  const match = ALL_NAV.find((item) => item.to === `/${first}`);
  return match?.key ?? "start";
}

function subscribeNarrow(onChange: () => void): () => void {
  const list = window.matchMedia(NARROW_QUERY);
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
}

/** Whether the rail shows icons only, live. */
function useIconRail(): boolean {
  return useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW_QUERY).matches);
}

/** An entry of the rail. While only its icon shows, a tooltip gives its name. */
function RailTab({ name, ...tab }: { name: string } & TabProps) {
  const iconOnly = useIconRail();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!iconOnly) setOpen(false);
  }, [iconOnly]);
  // Always inside the tooltip: the tab keeps the focus when the width changes.
  return (
    <Tooltip
      content={name}
      relationship="label"
      positioning="after"
      visible={iconOnly && open}
      onVisibleChange={(_, data) => setOpen(iconOnly && data.visible)}
    >
      <Tab {...tab} />
    </Tooltip>
  );
}

export function AppShell() {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const atmosphere = useAtmosphereStyles();
  const motionStyles = useMotionStyles();
  const mode = useThemeMode();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const me = useMe();
  const { signOut } = useGuardedSignOut();
  const config = useClientConfig();
  const selected = currentKey(pathname);
  const unread = useUnreadCount();
  const main = useViewFocus();
  useNavigateEvents();
  useDictationActivation();
  useTelemetryReporter();
  const balance = me.data?.user.credits?.balance;
  // A switch the server turned off hides its view; a missing switch counts as off.
  const features = config.data?.features;
  const switchedOn = (item: NavItem) => {
    const feature = FEATURE[item.key];
    return feature === undefined || features?.[feature] === true;
  };
  const chatsOn = features?.chats === true;
  // The KI-Chat shows only to people who may use it (it is among their chatbots).
  const kiChat = useKiChatAvailable();
  // The Lernbegleitung's entry carries the learner's own name for it.
  const learningName = useLearningName(features?.learning_assistant === true);
  const nav = NAV.filter(
    (item) => switchedOn(item) && (item.key !== "kiChat" || (chatsOn && kiChat)),
  );
  const learn = LEARN.filter(switchedOn);
  const assistants = ASSISTANTS.filter(switchedOn);
  const unreadCount = unread ?? 0;

  const go = (value: unknown) => {
    const item = ALL_NAV.find((candidate) => candidate.key === value);
    if (item) void navigate({ to: item.to });
  };

  const tab = (item: NavItem) => {
    const label =
      item.key === "learning" && learningName !== null ? learningName : t(`nav.${item.key}`);
    const badge = item.key === "inbox" && unreadCount > 0;
    return (
      <RailTab
        key={item.key}
        value={item.key}
        icon={item.icon}
        name={badge ? t("nav.inboxUnread", { count: unreadCount }) : label}
      >
        <span className={styles.label}>{label}</span>
        {badge && (
          <CounterBadge
            className={styles.badge}
            count={unreadCount}
            overflowCount={99}
            size="small"
            aria-hidden
          />
        )}
      </RailTab>
    );
  };

  return (
    <div className={styles.root}>
      {mode !== "contrast" && (
        <div className={atmosphere.layers} aria-hidden="true">
          <div className={mergeClasses(atmosphere.dots, mode === "dark" && atmosphere.dotsDark)} />
          <div className={mergeClasses(atmosphere.glow, mode === "dark" && atmosphere.glowDark)} />
        </div>
      )}
      <TelemetryConsentDialog />
      <header className={styles.header}>
        <span className={styles.wordmark}>{t("app.name")}</span>
        {balance !== undefined && (
          <Caption1 className={styles.credits}>
            {t("app.credits", {
              count: creditCount(balance),
              balance: formatBalance(balance, i18n.language),
            })}
          </Caption1>
        )}
        {me.data && (
          <Menu>
            <MenuTrigger disableButtonEnhancement>
              <MenuButton
                appearance="subtle"
                icon={<Avatar name={me.data.user.display_name} size={24} color="brand" />}
              >
                {me.data.user.display_name}
              </MenuButton>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem icon={<SignOutRegular />} onClick={() => void signOut()}>
                  {t("auth.signOut")}
                </MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
        )}
      </header>

      <nav className={styles.rail} aria-label={t("nav.label")}>
        <div className={mergeClasses(styles.railGroups, styles.railPadding)}>
          <TabList vertical selectedValue={selected} onTabSelect={(_, data) => go(data.value)}>
            {nav.map(tab)}
          </TabList>
          {learn.length > 0 && (
            <div>
              <Caption1 id="nav-learn" className={styles.groupHeading}>
                {t("nav.learn")}
              </Caption1>
              <TabList
                vertical
                aria-labelledby="nav-learn"
                selectedValue={selected}
                onTabSelect={(_, data) => go(data.value)}
              >
                {learn.map(tab)}
              </TabList>
            </div>
          )}
          {assistants.length > 0 && (
            <div>
              <Caption1 id="nav-assistants" className={styles.groupHeading}>
                {t("nav.assistants")}
              </Caption1>
              <TabList
                vertical
                aria-labelledby="nav-assistants"
                selectedValue={selected}
                onTabSelect={(_, data) => go(data.value)}
              >
                {assistants.map(tab)}
              </TabList>
            </div>
          )}
        </div>
        <TabList
          vertical
          className={styles.railPadding}
          selectedValue={selected}
          onTabSelect={(_, data) => go(data.value)}
        >
          {tab(SETTINGS)}
        </TabList>
      </nav>

      <main ref={main} className={mergeClasses(surface.surface, styles.main)}>
        {/* Outlive a switch to another view: transcript drafts, analysis runs, Nib's
            conversation, the turns and folders of chats on local folders, and the tool pages. */}
        <MeetingSessionProvider>
          <NibSessionProvider>
            <ChatSessionProvider>
              <KeptViewsProvider>
                {/* Keyed by the top-level route: a new view arrives, a move inside one does not. */}
                <div
                  key={pathname.split("/")[1] ?? ""}
                  className={mergeClasses(styles.view, motionStyles.enter)}
                >
                  <Outlet />
                </div>
              </KeptViewsProvider>
            </ChatSessionProvider>
          </NibSessionProvider>
        </MeetingSessionProvider>
      </main>
    </div>
  );
}

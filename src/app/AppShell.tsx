/**
 * The main window frame, modelled on the web app: a warm page carrying the
 * wordmark, credits and account on top, the navigation rail on the left and
 * the current view on a card surface. Below about 900 px the rail shows icons
 * only.
 */
import {
  Avatar,
  Caption1,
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
  tokens,
} from "@fluentui/react-components";
import {
  ChatMultipleRegular,
  FolderRegular,
  HistoryRegular,
  HomeRegular,
  SettingsRegular,
  SignOutRegular,
  SparkleRegular,
  WrenchRegular,
} from "@fluentui/react-icons";
import { Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { useClientConfig, useMe, useSignOut } from "@/auth/session";
import { useSurfaceStyles } from "@/components/Surface";
import { useKiChatAvailable } from "@/features/chats/chats";
import { fonts } from "./theme";

const NARROW = "@media (max-width: 900px)";

const useStyles = makeStyles({
  root: {
    display: "grid",
    gridTemplateRows: "auto 1fr",
    gridTemplateColumns: "auto 1fr",
    columnGap: tokens.spacingHorizontalM,
    height: "100vh",
    boxSizing: "border-box",
    padding: `0 ${tokens.spacingHorizontalM} ${tokens.spacingVerticalM} 0`,
    backgroundColor: tokens.colorNeutralBackground2,
  },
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
    padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalS} ${tokens.spacingVerticalS}`,
    minWidth: "184px",
    [NARROW]: { minWidth: "auto" },
  },
  label: { [NARROW]: { display: "none" } },
  main: {
    display: "block",
    minHeight: 0,
    overflowY: "auto",
    padding: tokens.spacingHorizontalXXXL,
    [NARROW]: { padding: tokens.spacingHorizontalXL },
  },
});

type NavKey = "start" | "kiChat" | "chats" | "tools" | "history" | "folders" | "settings";

const NAV: { key: NavKey; to: string; icon: ReactElement }[] = [
  { key: "start", to: "/", icon: <HomeRegular /> },
  { key: "kiChat", to: "/ki-chat", icon: <SparkleRegular /> },
  { key: "chats", to: "/chats", icon: <ChatMultipleRegular /> },
  { key: "tools", to: "/tools", icon: <WrenchRegular /> },
  { key: "history", to: "/history", icon: <HistoryRegular /> },
  { key: "folders", to: "/folders", icon: <FolderRegular /> },
];
const SETTINGS = { key: "settings", to: "/settings", icon: <SettingsRegular /> } as const;

function currentKey(pathname: string): NavKey {
  const first = pathname.split("/")[1] ?? "";
  const match = [...NAV, SETTINGS].find((item) => item.to === `/${first}`);
  return match?.key ?? "start";
}

export function AppShell() {
  const styles = useStyles();
  const surface = useSurfaceStyles();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const me = useMe();
  const signOut = useSignOut();
  const config = useClientConfig();
  const selected = currentKey(pathname);
  const balance = me.data?.user.credits?.balance;
  // A switch the server turned off hides its view; a missing switch counts as off.
  const chatsOn = config.data?.features?.chats === true;
  // The KI-Chat shows only to people who may use it (it is among their chatbots).
  const kiChat = useKiChatAvailable();
  const nav = NAV.filter(
    (item) => (item.key !== "chats" || chatsOn) && (item.key !== "kiChat" || (chatsOn && kiChat)),
  );

  const go = (value: unknown) => {
    const item = [...NAV, SETTINGS].find((candidate) => candidate.key === value);
    if (item) void navigate({ to: item.to });
  };

  const tab = (item: { key: NavKey; icon: ReactElement }) => (
    <Tab key={item.key} value={item.key} icon={item.icon} aria-label={t(`nav.${item.key}`)}>
      <span className={styles.label}>{t(`nav.${item.key}`)}</span>
    </Tab>
  );

  return (
    <div className={styles.root}>
      <header className={styles.header}>
        <span className={styles.wordmark}>{t("app.name")}</span>
        {balance !== undefined && (
          <Caption1 className={styles.credits}>{t("app.credits", { balance })}</Caption1>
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
                <MenuItem icon={<SignOutRegular />} onClick={() => signOut.mutate()}>
                  {t("auth.signOut")}
                </MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
        )}
      </header>

      <nav className={styles.rail} aria-label={t("nav.label")}>
        <TabList vertical selectedValue={selected} onTabSelect={(_, data) => go(data.value)}>
          {nav.map(tab)}
        </TabList>
        <TabList vertical selectedValue={selected} onTabSelect={(_, data) => go(data.value)}>
          {tab(SETTINGS)}
        </TabList>
      </nav>

      <main className={mergeClasses(surface.surface, styles.main)}>
        <Outlet />
      </main>
    </div>
  );
}

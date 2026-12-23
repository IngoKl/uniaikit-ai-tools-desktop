/**
 * The page around everything shown before the app: the wordmark on paper,
 * one card with a serif title, and an optional line below it.
 *
 * It takes over the window, so its title takes the focus: a screen reader
 * reads from there, and a dialog left open in the app behind it lets go of
 * the page.
 */
import { makeStyles, tokens } from "@fluentui/react-components";
import { type ReactNode, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { fonts } from "@/app/theme";
import { Surface } from "@/components/Surface";

const useStyles = makeStyles({
  root: {
    minHeight: "100vh",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: tokens.spacingVerticalXL,
    padding: tokens.spacingHorizontalXL,
    boxSizing: "border-box",
    backgroundColor: tokens.colorNeutralBackground2,
  },
  wordmark: {
    fontFamily: fonts.logo,
    fontSize: "1.75rem",
    fontWeight: 600,
    letterSpacing: "-0.02em",
    fontVariationSettings: '"opsz" 28, "SOFT" 50',
    color: tokens.colorNeutralForeground1,
  },
  card: { width: "100%", maxWidth: "440px", boxSizing: "border-box" },
  title: {
    margin: 0,
    fontFamily: fonts.display,
    fontWeight: 400,
    fontSize: "2rem",
    lineHeight: 1.15,
    letterSpacing: "-0.015em",
    outlineStyle: "none",
  },
});

export function AuthPage({
  title,
  children,
  footer,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <main className={styles.root}>
      <span className={styles.wordmark} aria-hidden>
        {t("app.name")}
      </span>
      <Surface as="div" className={styles.card}>
        <h1 ref={heading} tabIndex={-1} className={styles.title}>
          {title}
        </h1>
        {children}
      </Surface>
      {footer}
    </main>
  );
}

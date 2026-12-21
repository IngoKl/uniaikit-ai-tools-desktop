/**
 * Renders untrusted Markdown from a model.
 *
 * Safety rules (AGENTS.md: „Untrusted output“):
 * - Raw HTML in the Markdown is never rendered (react-markdown's default),
 *   and the tree is sanitized again with rehype-sanitize.
 * - Links open in the system browser, only for http(s) and mailto.
 * - Images are not loaded: a remote image would leak that the result was
 *   viewed. Their alt text is shown instead.
 */
import { Link, makeStyles, tokens } from "@fluentui/react-components";
import type { ComponentProps } from "react";
import Markdown, { type Components } from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { useServices } from "@/app/services";

const SAFE_LINK = /^(https?:|mailto:)/i;

const useStyles = makeStyles({
  root: {
    lineHeight: tokens.lineHeightBase400,
    overflowWrap: "anywhere",
    "& pre": {
      backgroundColor: tokens.colorNeutralBackground3,
      padding: tokens.spacingHorizontalM,
      borderRadius: tokens.borderRadiusMedium,
      overflowX: "auto",
    },
    "& code": { fontFamily: tokens.fontFamilyMonospace },
    "& table": { borderCollapse: "collapse" },
    "& th, & td": {
      border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
      padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalS}`,
    },
  },
});

export function MarkdownView({ markdown }: { markdown: string }) {
  const styles = useStyles();
  const { bridge } = useServices();

  const components: Components = {
    a: ({ href, children }: ComponentProps<"a">) => {
      if (href === undefined || !SAFE_LINK.test(href)) return <span>{children}</span>;
      return (
        <Link
          href={href}
          onClick={(event) => {
            event.preventDefault();
            void bridge.openExternal(href).catch(() => {});
          }}
        >
          {children}
        </Link>
      );
    },
    img: ({ alt }: ComponentProps<"img">) => (alt ? <span>[{alt}]</span> : null),
  };

  return (
    <div className={styles.root}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        components={components}
      >
        {markdown}
      </Markdown>
    </div>
  );
}

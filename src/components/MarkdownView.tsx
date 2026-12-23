/**
 * Renders untrusted Markdown from a model.
 *
 * Safety rules (AGENTS.md: „Untrusted output“):
 * - Raw HTML in the Markdown is never rendered (react-markdown's default),
 *   and the tree is sanitized again with rehype-sanitize.
 * - Links open in the system browser, only for http(s) and mailto. Opening
 *   one sends its whole address, which the model wrote, so the person sees
 *   where it leads first: the host follows a text that is not the address
 *   itself, and the tooltip shows all of it.
 * - Images are not loaded: a remote image would leak that the result was
 *   viewed. Their alt text is shown instead.
 */
import { Link, makeStyles, tokens } from "@fluentui/react-components";
import { type ComponentProps, isValidElement, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { useOpenExternal } from "./OpenLink";

const SAFE_LINK = /^(https?:|mailto:)/i;

/** Where a link leads, in short: the host or the mail address. */
function destinationOf(href: string): string {
  try {
    const url = new URL(href);
    return url.protocol === "mailto:" ? url.pathname : url.host;
  } catch {
    return href;
  }
}

function textOf(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return typeof node === "string" ? node : "";
}

/**
 * Whether the link's text is the address itself, whatever follows the host.
 * Compared as written: a look-alike letter or a hidden character differs.
 */
function namesDestination(text: string, destination: string): boolean {
  const [host] = text
    .trim()
    .toLowerCase()
    .replace(/^(https?:\/\/|mailto:)/, "")
    .split(/[/?#\\]/, 1);
  return host === destination.toLowerCase();
}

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
  destination: { color: tokens.colorNeutralForeground3 },
});

export function MarkdownView({ markdown }: { markdown: string }) {
  const styles = useStyles();
  const openLink = useOpenExternal();

  const components: Components = {
    a: ({ href, children }: ComponentProps<"a">) => {
      if (href === undefined || !SAFE_LINK.test(href)) return <span>{children}</span>;
      const destination = destinationOf(href);
      return (
        <Link
          href={href}
          title={href}
          onClick={(event) => {
            event.preventDefault();
            openLink(href);
          }}
        >
          {children}
          {!namesDestination(textOf(children), destination) && (
            <>
              {" "}
              {/* Isolated: a direction override in the text must not reorder it. */}
              <bdi dir="ltr" className={styles.destination}>
                ({destination})
              </bdi>
            </>
          )}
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

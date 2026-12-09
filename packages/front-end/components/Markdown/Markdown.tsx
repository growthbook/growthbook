import {
  DetailedHTMLProps,
  FC,
  HTMLAttributes,
  ReactNode,
  useMemo,
} from "react";
import Link from "next/link";
import clsx from "clsx";
import ReactMarkdown, { Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import AuthorizedImage from "@/components/AuthorizedImage";
import MarkdownCodeBlock from "@/components/SyntaxHighlighting/MarkdownCodeBlock";
import styles from "./Markdown.module.scss";
import { isMentionHref, parseMentionHref } from "./mentions";
import InlineMention from "./InlineMention";

const imageCache = {};

// An indented line reads as it would without the indent, never as code: the
// rich text editor writes a nested list item that way.
const noIndentedCode: NonNullable<Options["remarkPlugins"]>[number] =
  function () {
    // Where remark-parse, whose types aren't a dependency here, reads its
    // micromark extensions from.
    const data = this.data() as { micromarkExtensions?: unknown[] };
    (data.micromarkExtensions ??= []).push({
      disable: { null: ["codeIndented"] },
    });
  };

interface MarkdownProps
  extends DetailedHTMLProps<HTMLAttributes<HTMLDivElement>, HTMLDivElement> {
  isPublic?: boolean;
  shareUid?: string;
  shareType?: "experiment" | "report";
  /**
   * Recognizes and rewrites hrefs for SPA navigation.
   * Return a root-relative href to render with Next.js Link, or null to leave
   * the link external.
   */
  resolveInternalHref?: (href: string) => string | null;
  // Opt-in: syntax-highlight fenced code blocks (lazy-loaded Prism). Enabled
  // on the review surfaces (revision descriptions / comments); other markdown
  // surfaces keep plain code blocks.
  highlightCode?: boolean;
  /**
   * Wraps each table in a div with this class, e.g. a frame it scrolls
   * sideways in while its header and body stay together.
   */
  tableFrameClassName?: string;
}

const Markdown: FC<MarkdownProps> = ({
  children,
  className,
  isPublic = false,
  shareUid,
  shareType = "experiment",
  resolveInternalHref,
  highlightCode = false,
  tableFrameClassName,
  ...props
}) => {
  if (typeof children !== "string") {
    console.error(
      "The Markdown component expects a single string as child. Received",
      typeof children,
    );
  }

  const text = typeof children === "string" ? children : "";

  const components = useMemo(
    () => ({
      a: ({ ...props }) => {
        const href = props.href ?? "";
        const mention = parseMentionHref(href);
        if (mention) {
          return <InlineMention {...mention}>{props.children}</InlineMention>;
        }
        const internalHref = resolveInternalHref?.(href) ?? null;
        if (internalHref !== null) {
          return <Link href={internalHref}>{props.children}</Link>;
        }
        return (
          <a href={href} target="_blank" rel="noreferrer">
            {props.children}
          </a>
        );
      },
      table: ({ children }: { children?: ReactNode }) => (
        <div className={styles.tableScroll}>
          <table>{children}</table>
        </div>
      ),
      img: ({ ...props }) => (
        <AuthorizedImage
          imageCache={imageCache}
          isPublic={isPublic}
          shareUid={shareUid}
          shareType={shareType}
          {...props}
        />
      ),
      ...(highlightCode
        ? {
            pre: ({ ...props }) => (
              <MarkdownCodeBlock>{props.children}</MarkdownCodeBlock>
            ),
          }
        : {}),
      ...(tableFrameClassName
        ? {
            table: ({ children }) => (
              <div className={tableFrameClassName}>
                <table>{children}</table>
              </div>
            ),
          }
        : {}),
    }),
    [
      isPublic,
      shareUid,
      shareType,
      resolveInternalHref,
      highlightCode,
      tableFrameClassName,
    ],
  );

  return (
    <div {...props} className={clsx(className, styles.markdown)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, noIndentedCode]}
        urlTransform={(url) => {
          if (isMentionHref(url)) return url;
          // even though we're on 9.0.0, the URL sanitization in our version is
          // messing up & in urls. This code come from the latest version of react-markdown
          const safeProtocol = /^(https?|ircs?|mailto|xmpp)$/i;
          const colon = url.indexOf(":");
          const questionMark = url.indexOf("?");
          const numberSign = url.indexOf("#");
          const slash = url.indexOf("/");

          if (
            // If there is no protocol, it’s relative.
            colon < 0 ||
            // If the first colon is after a `?`, `#`, or `/`, it’s not a protocol.
            (slash > -1 && colon > slash) ||
            (questionMark > -1 && colon > questionMark) ||
            (numberSign > -1 && colon > numberSign) ||
            // It is a protocol, it should be allowed.
            safeProtocol.test(url.slice(0, colon))
          ) {
            return url;
          }
          return "";
        }}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
};
export default Markdown;

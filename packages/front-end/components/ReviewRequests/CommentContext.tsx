import { useLayoutEffect, useRef, useState } from "react";
import { Flex } from "@radix-ui/themes";
import type { ReviewAnchor } from "shared/validators";
import type { ReviewComment } from "@/components/Notifications/types";
import ExpandableBlock from "@/ui/ExpandableBlock";
import Text from "@/ui/Text";
import { CommentBody, CommentHeader, CommentLine } from "./CommentParts";
import { changeElement } from "./highlight";
import styles from "./CommentContext.module.scss";

// A picture of the line as the page draws it, whichever card or diff that is.
function copyOfLine(anchor: ReviewAnchor): HTMLElement | null {
  const line = changeElement(anchor);
  // A whole rule is too much to repeat; its label says enough.
  if (!line || line.matches("[data-review-rule]")) return null;
  const copy = line.cloneNode(true);
  if (!(copy instanceof HTMLElement)) return null;
  copy
    .querySelectorAll("button[data-comment-ids], button[data-comment-on]")
    .forEach((el) => el.remove());
  // The page finds its own lines by these.
  [copy, ...copy.querySelectorAll("*")].forEach((el) =>
    [...el.attributes].forEach(({ name }) => {
      if (name === "id" || /^data-(review|comment|line)/.test(name)) {
        el.removeAttribute(name);
      }
    }),
  );
  return copy.textContent?.trim() ? copy : null;
}

function LineCopy({ anchor }: { anchor: ReviewAnchor }) {
  const box = useRef<HTMLDivElement>(null);
  const [empty, setEmpty] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const copy = copyOfLine(anchor);
    el.inert = true;
    el.replaceChildren(...(copy ? [copy] : []));
    setEmpty(!copy);
    return () => el.replaceChildren();
  }, [anchor]);
  return <div ref={box} className={styles.line} hidden={empty} />;
}

// What a comment being written is about, where the page itself is covered: its
// place, the line there, and what it answers.
export default function CommentContext({
  label,
  anchor = null,
  comments = [],
}: {
  label: string | null;
  anchor?: ReviewAnchor | null;
  comments?: ReviewComment[];
}) {
  if (!label && !comments.length) return null;
  return (
    <div className={styles.context}>
      {/* Most of the room above a phone's keyboard is for the writing. */}
      <ExpandableBlock maxHeight={96}>
        <Flex direction="column" gap="2">
          {label && (
            <Text as="div" size="sm" weight="medium" color="text-mid">
              {label}
            </Text>
          )}
          {anchor && <LineCopy anchor={anchor} />}
          {comments.map((c, i) => (
            <CommentLine key={c.id} comment={c}>
              <CommentHeader comment={c} reply={i > 0} />
              <CommentBody comment={c} />
            </CommentLine>
          ))}
        </Flex>
      </ExpandableBlock>
    </div>
  );
}

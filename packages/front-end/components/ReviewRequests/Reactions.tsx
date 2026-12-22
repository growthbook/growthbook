import { ReactNode, useMemo, useState } from "react";
import { PiSmiley } from "react-icons/pi";
import clsx from "clsx";
import emoji from "@jukben/emoji-search";
import type { ReviewComment } from "@/components/Notifications/types";
import { GrowthBookMark } from "@/components/Layout/GrowthBookLogo";
import { Popover } from "@/ui/Popover";
import { TextField } from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import styles from "./ReviewRail.module.scss";

export type Reacting = {
  userId: string | null;
  onAdd: (commentId: string, emoji: string) => Promise<void>;
  onRemove: (reactionId: string) => Promise<void>;
};

// Three rows: verdicts and review shorthand first, then everyday reactions.
const DEFAULTS: { char: string; name: string }[] = [
  ["👍", "thumbs up"],
  ["👎", "thumbs down"],
  ["✅", "check"],
  ["❌", "cross"],
  ["👀", "looking"],
  ["🚀", "ship it"],
  ["🎉", "celebrate"],
  ["💯", "100"],
  ["⚠️", "warning"],
  ["🐛", "bug"],
  ["🔥", "fire"],
  ["💡", "idea"],
  ["❓", "question"],
  ["🤔", "thinking"],
  ["🙏", "thanks"],
  ["👏", "clap"],
  ["😄", "smile"],
  ["😂", "laugh"],
  ["😅", "sweat smile"],
  ["😬", "grimace"],
  ["😐", "meh"],
  ["🤷", "shrug"],
  ["❤️", "heart"],
  [":gb:", "growthbook"],
].map(([char, name]) => ({ char, name }));
const SHOWN = DEFAULTS.length;

// Icons drawn for a ":name:" reaction.
const ICONS: Record<string, { keywords: string[]; draw: () => JSX.Element }> = {
  ":gb:": { keywords: ["gb", "growthbook"], draw: () => <GrowthBookMark /> },
};

// Names first, then keywords that start with what's typed; the library alone
// also matches inside words ("cat" finds "communication").
function search(q: string) {
  const rank = (e: { name: string; keywords: string[] }) =>
    e.name.startsWith(q)
      ? 0
      : e.name.includes(q)
        ? 1
        : e.keywords.some((k) => k.startsWith(q))
          ? 2
          : 3;
  const icons = Object.entries(ICONS)
    .filter(([, icon]) => icon.keywords.some((k) => k.startsWith(q)))
    .map(([char, icon]) => ({ char, name: icon.keywords[1] ?? char }));
  const emojis = emoji(q)
    .map((e, i) => ({ e, i, r: rank(e) }))
    .filter(({ r }) => r < 3)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(({ e }) => ({ char: e.char, name: e.name }));
  return [...icons, ...emojis].slice(0, SHOWN);
}

// An emoji, an icon, or an unknown ":name:" shown as its name.
function ReactionGlyph({ text }: { text: string }) {
  const icon = ICONS[text];
  if (icon) return <span className={styles.reactionIcon}>{icon.draw()}</span>;
  if (text.startsWith(":")) {
    return <span className={styles.reactionCode}>{text}</span>;
  }
  return <span>{text}</span>;
}

type Group = { char: string; mine: ReviewComment | null; names: string[] };

function groupReactions(list: ReviewComment[], userId: string | null) {
  const groups = new Map<string, Group>();
  list.forEach((r) => {
    const g = groups.get(r.text) ?? { char: r.text, mine: null, names: [] };
    if (r.author?.id === userId) g.mine = r;
    g.names.push(r.author?.name || "Unknown");
    groups.set(r.text, g);
  });
  return [...groups.values()];
}

// Picks one emoji: a review-minded few, or any by name.
export function ReactionPicker({ onPick }: { onPick: (char: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const found = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? search(q) : DEFAULTS;
  }, [query]);
  const pick = (char: string) => {
    setOpen(false);
    setQuery("");
    onPick(char);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      side="bottom"
      align="end"
      showArrow={false}
      contentClassName={styles.picker}
      trigger={
        <button
          type="button"
          className={styles.reactButton}
          aria-label="Add reaction"
        >
          <PiSmiley />
        </button>
      }
      content={
        <div>
          <TextField
            size="sm"
            aria-label="Search emoji"
            placeholder="Search emoji"
            value={query}
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && found[0]) {
                e.preventDefault();
                pick(found[0].char);
              }
            }}
            mb="2"
          />
          <div className={styles.pickerGrid}>
            {found.map((e) => (
              <button
                key={e.name}
                type="button"
                className={styles.pickerEmoji}
                aria-label={e.name}
                onClick={() => pick(e.char)}
              >
                <ReactionGlyph text={e.char} />
              </button>
            ))}
            {!found.length && (
              <span className={styles.pickerNone}>No emoji found</span>
            )}
          </div>
        </div>
      }
    />
  );
}

// A comment's reactions, one chip per emoji, then a way to add another. Yours
// toggles off; others' adds one of your own.
export function ReactionRow({
  commentId,
  list,
  reacting,
  onPick,
  end = null,
}: {
  commentId: string;
  list: ReviewComment[];
  reacting: Reacting | null;
  onPick: (char: string) => void;
  // At the row's bottom right, e.g. the thread's Reply.
  end?: ReactNode;
}) {
  if (!list.length) return null;
  const groups = groupReactions(list, reacting?.userId ?? null);
  return (
    <div className={styles.reactions} data-reactions>
      {groups.map((g) => (
        <Tooltip key={g.char} content={g.names.join(", ")}>
          <button
            type="button"
            className={clsx(styles.reaction, g.mine && styles.reactionMine)}
            aria-pressed={!!g.mine}
            aria-disabled={!reacting}
            onClick={() => {
              if (!reacting) return;
              if (g.mine) void reacting.onRemove(g.mine.id);
              else void reacting.onAdd(commentId, g.char);
            }}
          >
            <ReactionGlyph text={g.char} />
            <span className={styles.reactionCount}>{g.names.length}</span>
          </button>
        </Tooltip>
      ))}
      {reacting && <ReactionPicker onPick={onPick} />}
      {end && <span className={styles.reactionsEnd}>{end}</span>}
    </div>
  );
}

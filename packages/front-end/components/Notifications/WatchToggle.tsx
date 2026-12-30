import { useState } from "react";
import { IconButton } from "@radix-ui/themes";
import { PiBell, PiBellFill } from "react-icons/pi";
import type { WatchedEntityType } from "shared/validators";
import { useWatching } from "@/services/WatchProvider";
import Tooltip from "@/ui/Tooltip";
import { useNotificationCenter } from "./useNotificationCenter";
import { useSetWatchLevel } from "./useSetWatchLevel";
import styles from "./WatchToggle.module.scss";

function Toggle({
  type,
  id,
  name,
}: {
  type: WatchedEntityType;
  id: string;
  name: string;
}) {
  const setWatchLevel = useSetWatchLevel(type, id);
  const { isWatching, refreshWatching } = useWatching();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const watching = isWatching(type, id);

  const toggle = async () => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      await setWatchLevel(watching ? "involved" : "watching");
      await refreshWatching();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Tooltip
      content={
        failed
          ? "That didn’t save, so try again"
          : watching
            ? "Stop watching"
            : "Watch"
      }
    >
      <IconButton
        variant="ghost"
        color={failed ? "red" : "gray"}
        radius="full"
        size="1"
        className={styles.toggle}
        style={{ margin: 0, flexShrink: 0 }}
        aria-pressed={watching}
        aria-label={`Watch ${name}`}
        // Disabling it would drop keyboard focus.
        aria-disabled={saving}
        data-failed={failed || undefined}
        onClick={toggle}
      >
        {watching ? <PiBellFill size={14} /> : <PiBell size={14} />}
      </IconButton>
    </Tooltip>
  );
}

// Beside a name in a list: there while watching it, else on hovering the row.
export default function WatchToggle(props: {
  type: WatchedEntityType;
  id: string;
  name: string;
}) {
  return useNotificationCenter() ? <Toggle {...props} /> : null;
}

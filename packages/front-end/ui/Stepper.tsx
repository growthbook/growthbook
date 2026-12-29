import { useLayoutEffect, useRef, useState } from "react";
import clsx from "clsx";
import { PiCheck } from "react-icons/pi";
import styles from "./Stepper.module.scss";

type StepperStep = {
  label: string;
  disabled?: boolean;
};

export default function Stepper({
  steps,
  current,
  onSelect,
}: {
  steps: StepperStep[];
  current: number;
  onSelect: (index: number) => void;
}) {
  // Short of room for every name, only the current step keeps its own. A
  // hidden copy, at its tightest, measures the room they all need.
  const list = useRef<HTMLOListElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const room = list.current;
    const needed = ruler.current;
    if (!room || !needed) return;
    const measure = () => setCompact(needed.offsetWidth > room.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(room);
    observer.observe(needed);
    return () => observer.disconnect();
  }, []);

  return (
    <div className={styles.root}>
      <ol
        ref={list}
        className={clsx(styles.stepper, styles.list, compact && styles.compact)}
      >
        {steps.map(({ label, disabled }, i) => (
          <li
            key={i}
            className={clsx(styles.step, {
              [styles.active]: i === current,
              [styles.completed]: i < current,
            })}
          >
            <button
              type="button"
              className={styles.button}
              disabled={disabled}
              aria-current={i === current ? "step" : undefined}
              onClick={() => onSelect(i)}
            >
              <span className={styles.number}>
                {i < current ? <PiCheck /> : i + 1}
              </span>
              <span className={styles.label}>{label}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className={styles.rulerFrame} aria-hidden>
        <div ref={ruler} className={clsx(styles.stepper, styles.ruler)}>
          {steps.map(({ label }, i) => (
            <span key={i} className={styles.step}>
              <span className={styles.button}>
                <span className={styles.number}>{i + 1}</span>
                <span className={styles.label}>{label}</span>
              </span>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

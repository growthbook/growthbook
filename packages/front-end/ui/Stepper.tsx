import clsx from "clsx";
import { PiCheck } from "react-icons/pi";
import styles from "./Stepper.module.scss";

export type StepperStep = {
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
  onSelect?: (index: number) => void;
}) {
  return (
    <ol className={styles.stepper}>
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
            disabled={disabled || !onSelect}
            aria-current={i === current ? "step" : undefined}
            onClick={() => onSelect?.(i)}
          >
            <span className={styles.number}>
              {i < current ? <PiCheck /> : i + 1}
            </span>
            {label}
          </button>
        </li>
      ))}
    </ol>
  );
}

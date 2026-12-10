import styles from "./NewFindingsDot.module.scss";

// Marks findings found since this viewer last opened the tab.
export default function NewFindingsDot() {
  return <span className={styles.dot} role="img" aria-label="New findings" />;
}

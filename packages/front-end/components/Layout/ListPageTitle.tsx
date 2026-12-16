import Heading, { HeadingProps } from "@/ui/Heading";
import styles from "./ListPageTitle.module.scss";

// A list page's title, for a page whose name the header also shows. Phones
// show it only there.
export default function ListPageTitle(props: Omit<HeadingProps, "as">) {
  return (
    <div className={styles.title}>
      <Heading as="h1" {...props} />
    </div>
  );
}

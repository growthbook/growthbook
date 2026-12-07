import { Fragment } from "react";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import TruncatedText from "@/ui/TruncatedText";

/** Why Populations were left out of the import picker, by reason. */
export type HiddenPopulations = {
  link: number;
  permission: number;
  athena: number;
  /** Their definitions no longer hold, so each can be fixed on its page. */
  broken: { id: string; name: string }[];
};

// The rest are counted, so a long list doesn't crowd the dialog
const MAX_NAMED = 3;

export function countHiddenPopulations(hidden: HiddenPopulations): number {
  return hidden.link + hidden.permission + hidden.athena + hidden.broken.length;
}

/**
 * One sentence per reason that applies, naming and linking each broken
 * Population so it can be fixed.
 */
export default function HiddenPopulationsReasons({
  hidden,
  attributeKey,
}: {
  hidden: HiddenPopulations;
  attributeKey: string;
}) {
  const { link, permission, athena, broken } = hidden;
  const named = broken.slice(0, MAX_NAMED);
  const unnamed = broken.length - named.length;
  return (
    <>
      {link > 0 && (
        <>
          {link} {link === 1 ? "has" : "have"} no identifier type linked to the{" "}
          <Text mono>{attributeKey}</Text> attribute on{" "}
          {link === 1 ? "its Data Source" : "their Data Sources"}.{" "}
        </>
      )}
      {permission > 0 &&
        (permission === 1
          ? "1 is on a Data Source you don't have permission to query. "
          : `${permission} are on Data Sources you don't have permission to query. `)}
      {athena > 0 &&
        `${athena} ${athena === 1 ? "is" : "are"} on Athena, which imports don't support yet. `}
      {broken.length > 0 && (
        <>
          {named.map((p, i) => (
            <Fragment key={p.id}>
              {i > 0 && (i === named.length - 1 && !unnamed ? " and " : ", ")}
              <Link href={`/populations/${p.id}`}>
                <TruncatedText text={p.name} maxWidth={200} focusable={false} />
              </Link>
            </Fragment>
          ))}
          {unnamed > 0 && ` and ${unnamed} more`}{" "}
          {broken.length === 1 ? "no longer works" : "no longer work"}, for
          example because a Saved Filter or Fact Table{" "}
          {broken.length === 1 ? "it uses" : "they use"} was deleted. Edit{" "}
          {broken.length === 1 ? "it" : "them"} to fix{" "}
          {broken.length === 1 ? "its definition" : "their definitions"}.{" "}
        </>
      )}
    </>
  );
}

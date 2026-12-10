import { Fragment, ReactNode } from "react";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import TruncatedText from "@/ui/TruncatedText";
import type { HiddenPopulations } from "@/components/SavedGroups/populationImportOptions";

type CountedReason = keyof HiddenPopulations["counts"];

/** What each reason says, for one Population or for several. */
const REASON_SENTENCES: Record<
  CountedReason,
  (count: number, attributeKey: string) => ReactNode
> = {
  unsupported: (n) =>
    n === 1
      ? "1 is on a Data Source that imports don't support yet."
      : `${n} are on Data Sources that imports don't support yet.`,
  permission: (n) =>
    n === 1
      ? "1 is on a Data Source you don't have permission to query."
      : `${n} are on Data Sources you don't have permission to query.`,
  link: (n, attributeKey) => (
    <>
      {n === 1 ? "1 has" : `${n} have`} no identifier type linked to the{" "}
      <Text mono>{attributeKey}</Text> attribute on{" "}
      {n === 1 ? "its Data Source" : "their Data Sources"}.
    </>
  ),
};

// The rest are counted, so a long list doesn't crowd the dialog
const MAX_NAMED = 3;

/** Names and links each broken Population, so it can be fixed. */
function BrokenPopulations({
  broken,
}: {
  broken: HiddenPopulations["broken"];
}) {
  const named = broken.slice(0, MAX_NAMED);
  const unnamed = broken.length - named.length;
  return (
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
      {broken.length === 1
        ? "no longer works, for example because a Saved Filter or Fact Table it uses was deleted. Edit it to fix its definition."
        : "no longer work, for example because a Saved Filter or Fact Table they use was deleted. Edit them to fix their definitions."}
    </>
  );
}

/** One sentence per reason that applies. */
export default function HiddenPopulationsReasons({
  hidden,
  attributeKey,
}: {
  hidden: HiddenPopulations;
  attributeKey: string;
}) {
  const reasons = (Object.keys(REASON_SENTENCES) as CountedReason[]).filter(
    (reason) => hidden.counts[reason] > 0,
  );
  return (
    <>
      {reasons.map((reason) => (
        <Fragment key={reason}>
          {REASON_SENTENCES[reason](hidden.counts[reason], attributeKey)}{" "}
        </Fragment>
      ))}
      {hidden.broken.length > 0 && (
        <>
          <BrokenPopulations broken={hidden.broken} />{" "}
        </>
      )}
    </>
  );
}

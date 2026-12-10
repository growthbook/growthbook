import React, { ReactNode } from "react";
import { PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS } from "shared/constants";
import Callout from "@/ui/Callout";

// Stands in for chat content that result retention removed
export default function RetentionNote({
  what,
  action,
}: {
  what: "Results" | "Reply";
  action?: ReactNode;
}) {
  return (
    <Callout status="info" size="sm" contentAlign="center" action={action}>
      {what} removed after {PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS} days
    </Callout>
  );
}

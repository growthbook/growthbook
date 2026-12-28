import { useUser } from "@/services/UserContext";
import { AppNotice } from "./notices";

export default function useMongoVersionNotices(): AppNotice[] {
  const { outdatedMongoVersion } = useUser();
  if (!outdatedMongoVersion) return [];
  return [
    {
      id: "outdated-mongo-version",
      severity: "warning",
      title: "Database upgrade needed",
      details: (
        <>
          Your MongoDB version
          {outdatedMongoVersion === "unknown"
            ? ""
            : ` (${outdatedMongoVersion})`}{" "}
          won&apos;t work with an upcoming GrowthBook release. Before you update
          GrowthBook, upgrade to MongoDB 4.4 or later, or AWS DocumentDB 5.0 or
          later, then restart GrowthBook.
        </>
      ),
    },
  ];
}

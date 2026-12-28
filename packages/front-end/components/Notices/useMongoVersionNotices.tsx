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
          Your database reports MongoDB version {outdatedMongoVersion}. An
          upcoming GrowthBook release won&apos;t start on it. Before you update
          GrowthBook, upgrade to MongoDB 4.4 or later, or AWS DocumentDB 5.0 or
          later, then restart GrowthBook.
        </>
      ),
    },
  ];
}

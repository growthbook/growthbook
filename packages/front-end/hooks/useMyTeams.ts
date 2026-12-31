import { useMemo } from "react";
import { useUser } from "@/services/UserContext";

export default function useMyTeams() {
  const { teams, userId } = useUser();
  return useMemo(
    () => (teams ?? []).filter((t) => t.members?.some((m) => m.id === userId)),
    [teams, userId],
  );
}

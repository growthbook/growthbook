import { useAuth } from "@/services/auth";

export function useRevisionMetadata(
  revisionId: string | undefined,
  mutateRevisions: () => Promise<unknown>,
) {
  const { apiCall } = useAuth();
  const save = async (field: "title" | "description", value: string) => {
    if (!revisionId) return;
    await apiCall(`/revision/${revisionId}/${field}`, {
      method: "PATCH",
      body: JSON.stringify({ [field]: value }),
    });
    await mutateRevisions();
  };
  return {
    onRenameRevision: (title: string) => save("title", title),
    onDescribeRevision: (description: string) =>
      save("description", description),
  };
}

import { OrganizationAIDataCounts } from "shared/ai";
import { OrganizationInterface } from "shared/types/organization";
import { disableOrganizationAI } from "back-end/src/models/OrganizationModel";
import { AIConversationModel } from "back-end/src/models/AIConversationModel";
import { VectorsModel } from "back-end/src/enterprise/models/VectorsModel";
import {
  countAuditByEntityType,
  dangerousDeleteAuditByEntityType,
} from "back-end/src/models/AuditModel";

// Embedding audit entries hold a full copy of each vector
const embeddingAuditEntity = VectorsModel.getModelConfig().auditLog?.entity;

export async function countOrganizationAIData(
  organization: string,
): Promise<OrganizationAIDataCounts> {
  const [conversations, embeddings, embeddingAuditEntries] = await Promise.all([
    AIConversationModel._dangerousCountByOrganization(organization),
    VectorsModel._dangerousCountByOrganization(organization),
    embeddingAuditEntity
      ? countAuditByEntityType(organization, embeddingAuditEntity)
      : 0,
  ]);
  return { conversations, embeddings, embeddingAuditEntries };
}

export async function dangerousClearOrganizationAIData(
  org: OrganizationInterface,
): Promise<{ turnedOffAI: boolean; deleted: OrganizationAIDataCounts }> {
  // Off first: while AI is on, ordinary edits regenerate embeddings
  const turnedOffAI = !!org.settings?.aiEnabled;
  if (turnedOffAI) await disableOrganizationAI(org.id);

  const [conversations, embeddings, embeddingAuditEntries] = await Promise.all([
    AIConversationModel._dangerousDeleteByOrganization(org.id),
    VectorsModel._dangerousDeleteByOrganization(org.id),
    embeddingAuditEntity
      ? dangerousDeleteAuditByEntityType(org.id, embeddingAuditEntity)
      : 0,
  ]);
  return {
    turnedOffAI,
    deleted: { conversations, embeddings, embeddingAuditEntries },
  };
}

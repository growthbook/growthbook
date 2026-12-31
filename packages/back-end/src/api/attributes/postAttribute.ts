import { postAttributeValidator } from "shared/validators";
import { OrganizationInterface } from "shared/types/organization";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { updateOrganization } from "back-end/src/models/OrganizationModel";
import { auditDetailsCreate } from "back-end/src/services/audit";
import { addTags } from "back-end/src/models/TagModel";
import { syncManagedWarehouseIdentifiersOnAttributeChange } from "back-end/src/services/clickhouse";
import { syncEventForwarderAfterAttributeSchemaChange } from "back-end/src/services/eventForwarder/attributeSync";
import {
  assertValidAttributeName,
  assertValidIdentifierDataType,
} from "back-end/src/services/attributes";
import { validatePayload } from "./validations";

export const postAttribute = createApiRequestHandler(postAttributeValidator)(
  async (req) => {
    // Create only: an update can't rename, so it must not reject a stored name
    assertValidAttributeName(req.body.property);
    const attribute = {
      ...req.body,
      ...(await validatePayload(req.context, req.body)),
    };

    const org = req.context.org;

    if (
      org.settings?.attributeSchema?.some(
        (attr) => attr.property === attribute.property,
      )
    ) {
      throw Error(
        `An attribute with property ${attribute.property} already exists!`,
      );
    }

    if (!req.context.permissions.canCreateAttribute(attribute))
      req.context.permissions.throwPermissionError();

    assertValidIdentifierDataType(attribute);

    const tags = req.body.tags ?? [];
    if (tags.length > 0) {
      await addTags(org.id, tags);
    }

    const updatedAttributeSchema = [
      ...(org.settings?.attributeSchema || []),
      attribute,
    ];

    const updates: Partial<OrganizationInterface> = {
      settings: {
        ...org.settings,
        attributeSchema: updatedAttributeSchema,
      },
    };

    await updateOrganization(org.id, updates);

    await syncManagedWarehouseIdentifiersOnAttributeChange(
      req.context,
      updatedAttributeSchema,
    );

    await syncEventForwarderAfterAttributeSchemaChange(req.context, {
      attributeSchema: updatedAttributeSchema,
    });

    await req.audit({
      event: "attribute.create",
      entity: {
        object: "attribute",
        id: attribute.property,
      },
      details: auditDetailsCreate(attribute),
    });

    return {
      attribute,
    };
  },
);

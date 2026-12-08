/**
 * Integration lookup shared by the webhook and collector endpoints.
 *
 * The X-OllinAI-Integration header is `{tenantId}:{integrationId}`. It identifies the
 * integration but proves nothing: the caller must also present a valid signature.
 */

import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { getDocumentClient, TableNames } from "@/lib/dynamo/client";
import { getIntegrationSecret } from "@/lib/integrations/secret";

export interface IntegrationLookupResult {
  tenantId: string;
  integrationId: string;
  /** Plaintext signing secret. Never log or return it. */
  secretKey: string;
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Returns the integration for the header value, or null when the value is malformed, the
 * integration does not exist, or it has no secret. Throws when the secret exists but
 * cannot be decrypted (server misconfiguration).
 */
export async function lookupIntegration(integrationKey: string): Promise<IntegrationLookupResult | null> {
  const parts = integrationKey.split(":");
  if (parts.length !== 2) return null;
  const [tenantId, integrationId] = parts;
  // Restrict the characters that become part of a DynamoDB key.
  if (!ID_RE.test(tenantId) || !ID_RE.test(integrationId)) return null;

  const result = await getDocumentClient().send(
    new GetCommand({
      TableName: TableNames.CONFIG,
      Key: { PK: `TENANT#${tenantId}`, SK: `INTEGRATION#${integrationId}` },
    })
  );
  if (!result.Item) return null;

  const entityData = result.Item.entityData as {
    secretKeyEnc?: string;
    secretKeyHash?: string;
  };
  const secretKey = getIntegrationSecret(tenantId, integrationId, entityData ?? {});
  if (!secretKey) return null;

  return { tenantId, integrationId, secretKey };
}

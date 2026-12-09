/**
 * Pure transformation used by scripts/migrate-integration-secrets.ts.
 *
 * Integrations created before secrets were encrypted hold the plaintext secret in
 * `secretKeyHash`. This converts one item to the encrypted form. It does no I/O.
 */

import { sealIntegrationSecret } from "@/lib/integrations/secret";
import { isEncrypted } from "@/lib/security/secret-box";

export interface IntegrationItem {
  PK: string;
  SK: string;
  entityData?: Record<string, unknown> & {
    integrationId?: string;
    secretKeyEnc?: string;
    secretKeyHash?: string;
  };
}

export type MigrationResult =
  | { action: "migrate"; item: IntegrationItem }
  | { action: "skip"; reason: string };

const PK_RE = /^TENANT#([A-Za-z0-9_-]{1,64})$/;
const SK_RE = /^INTEGRATION#([A-Za-z0-9_-]{1,64})$/;

export function migrateIntegrationItem(item: IntegrationItem): MigrationResult {
  const pk = PK_RE.exec(item.PK);
  const sk = SK_RE.exec(item.SK);
  if (!pk || !sk) return { action: "skip", reason: "not an integration item" };

  const data = item.entityData;
  if (!data) return { action: "skip", reason: "no entityData" };
  if (data.secretKeyEnc) {
    // Already encrypted. A leftover plaintext copy is removed on the next rotation.
    return data.secretKeyHash
      ? { action: "migrate", item: { ...item, entityData: withoutLegacy(data) } }
      : { action: "skip", reason: "already encrypted" };
  }
  const legacy = data.secretKeyHash;
  if (!legacy) return { action: "skip", reason: "no secret" };
  if (isEncrypted(legacy)) return { action: "skip", reason: "secretKeyHash holds an envelope; inspect manually" };

  const enc = sealIntegrationSecret(pk[1], sk[1], legacy);
  const next = withoutLegacy(data);
  next.secretKeyEnc = enc;
  return { action: "migrate", item: { ...item, entityData: next } };
}

function withoutLegacy(data: NonNullable<IntegrationItem["entityData"]>) {
  const rest = { ...data };
  delete rest.secretKeyHash;
  return rest;
}

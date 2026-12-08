/**
 * Access to an integration's signing secret.
 *
 * New and rotated secrets are stored encrypted in `secretKeyEnc`. Integrations created
 * before encryption was added still hold the plaintext secret in `secretKeyHash` (a
 * misleading name). They keep working, and `scripts/migrate-integration-secrets.ts`
 * converts them.
 */

import { decryptSecret, encryptSecret, isEncrypted } from "@/lib/security/secret-box";

interface StoredSecret {
  secretKeyEnc?: string;
  /** Legacy: the plaintext secret. Not a hash despite the name. */
  secretKeyHash?: string;
}

/** AAD binding a ciphertext to one integration. */
export function integrationSecretAad(tenantId: string, integrationId: string): string {
  return `integration:${tenantId}:${integrationId}`;
}

/** Encrypts a freshly generated secret for storage in `secretKeyEnc`. */
export function sealIntegrationSecret(tenantId: string, integrationId: string, secret: string): string {
  return encryptSecret(secret, integrationSecretAad(tenantId, integrationId));
}

/**
 * Returns the plaintext signing secret for an integration, or null when it has none.
 * Throws SecretKeyError / SecretDecryptionError when an encrypted value cannot be read:
 * callers must treat that as a server misconfiguration, not as a bad request.
 */
export function getIntegrationSecret(
  tenantId: string,
  integrationId: string,
  data: StoredSecret
): string | null {
  if (data.secretKeyEnc) {
    return decryptSecret(data.secretKeyEnc, integrationSecretAad(tenantId, integrationId));
  }
  if (data.secretKeyHash && !isEncrypted(data.secretKeyHash)) {
    return data.secretKeyHash;
  }
  return null;
}

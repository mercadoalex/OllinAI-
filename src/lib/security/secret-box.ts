/**
 * Authenticated encryption for secrets stored in the database (AES-256-GCM).
 *
 * Webhook and collector signatures are HMACs, so the server needs the raw integration
 * secret and cannot store only a hash. Encrypting it with a key that never reaches the
 * database means a database read, a backup, or a log leak does not expose usable secrets.
 *
 * The key comes from INTEGRATION_SECRET_ENCRYPTION_KEY: 32 random bytes, as 64 hex
 * characters or base64. Generate one with:  openssl rand -hex 32
 *
 * Stored format:  enc:v1:<iv>:<tag>:<ciphertext>   (each part base64)
 * The additional authenticated data (AAD) ties a ciphertext to its record, so a value
 * copied from one integration to another fails to decrypt.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "crypto";

export const ENCRYPTION_KEY_ENV = "INTEGRATION_SECRET_ENCRYPTION_KEY";
const PREFIX = "enc:v1:";
const KEY_BYTES = 32;
const IV_BYTES = 12;

/** Thrown when the encryption key is missing or malformed. */
export class SecretKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretKeyError";
  }
}

/** Thrown when a stored value cannot be authenticated or decoded. */
export class SecretDecryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretDecryptionError";
  }
}

function loadKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const raw = env[ENCRYPTION_KEY_ENV]?.trim();
  if (!raw) {
    throw new SecretKeyError(`${ENCRYPTION_KEY_ENV} is not set`);
  }
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    key = Buffer.from(raw, "hex");
  } else if (/^[A-Za-z0-9+/]{43}=?$/.test(raw)) {
    key = Buffer.from(raw, "base64");
  }
  if (!key || key.length !== KEY_BYTES) {
    throw new SecretKeyError(`${ENCRYPTION_KEY_ENV} must be 32 bytes (64 hex characters or base64)`);
  }
  return key;
}

/** True when the stored value is an encrypted envelope (as opposed to a legacy plaintext secret). */
export function isEncrypted(stored: string): boolean {
  return stored.startsWith(PREFIX);
}

/** Encrypts plaintext for storage. Throws SecretKeyError when no valid key is configured. */
export function encryptSecret(plaintext: string, aad: string, env: NodeJS.ProcessEnv = process.env): string {
  const key = loadKey(env);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

/**
 * Decrypts a stored value. Throws SecretKeyError when no valid key is configured, and
 * SecretDecryptionError when the value was tampered with, belongs to another record, or
 * was encrypted with a different key.
 */
export function decryptSecret(stored: string, aad: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!isEncrypted(stored)) {
    throw new SecretDecryptionError("value is not an encrypted envelope");
  }
  const key = loadKey(env);
  const parts = stored.slice(PREFIX.length).split(":");
  if (parts.length !== 3) {
    throw new SecretDecryptionError("malformed envelope");
  }
  try {
    const [iv, tag, ciphertext] = parts.map((p) => Buffer.from(p, "base64"));
    if (iv.length !== IV_BYTES || tag.length !== 16) {
      throw new Error("bad iv or tag length");
    }
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    // Do not include the underlying message: it can hint at which check failed.
    throw new SecretDecryptionError("cannot decrypt value (wrong key, wrong record, or corrupted data)");
  }
}

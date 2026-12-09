import { describe, it, expect } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  isEncrypted,
  SecretDecryptionError,
  SecretKeyError,
  ENCRYPTION_KEY_ENV,
} from "@/lib/security/secret-box";

const KEY_HEX = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const OTHER_KEY_HEX = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";
const env = (key?: string) => ({ [ENCRYPTION_KEY_ENV]: key }) as unknown as NodeJS.ProcessEnv;

describe("secret-box", () => {
  it("round-trips a secret", () => {
    const stored = encryptSecret("my-signing-secret", "aad-1", env(KEY_HEX));
    expect(isEncrypted(stored)).toBe(true);
    expect(stored).not.toContain("my-signing-secret");
    expect(decryptSecret(stored, "aad-1", env(KEY_HEX))).toBe("my-signing-secret");
  });

  it("uses a fresh IV, so equal secrets encrypt differently", () => {
    const a = encryptSecret("same", "aad", env(KEY_HEX));
    const b = encryptSecret("same", "aad", env(KEY_HEX));
    expect(a).not.toBe(b);
  });

  it("accepts a base64 key", () => {
    const b64 = Buffer.from(KEY_HEX, "hex").toString("base64");
    const stored = encryptSecret("x", "aad", env(b64));
    expect(decryptSecret(stored, "aad", env(KEY_HEX))).toBe("x");
  });

  it("refuses to decrypt for a different record (AAD)", () => {
    const stored = encryptSecret("x", "integration:t1:i1", env(KEY_HEX));
    expect(() => decryptSecret(stored, "integration:t1:i2", env(KEY_HEX))).toThrow(SecretDecryptionError);
  });

  it("refuses to decrypt with a different key", () => {
    const stored = encryptSecret("x", "aad", env(KEY_HEX));
    expect(() => decryptSecret(stored, "aad", env(OTHER_KEY_HEX))).toThrow(SecretDecryptionError);
  });

  it("detects tampering with any part", () => {
    const stored = encryptSecret("a-secret-value", "aad", env(KEY_HEX));
    const [prefix, iv, tag, ct] = [stored.slice(0, 7), ...stored.slice(7).split(":")];
    const flip = (b64: string) => {
      const buf = Buffer.from(b64, "base64");
      buf[0] ^= 1;
      return buf.toString("base64");
    };
    for (const tampered of [
      `${prefix}${flip(iv)}:${tag}:${ct}`,
      `${prefix}${iv}:${flip(tag)}:${ct}`,
      `${prefix}${iv}:${tag}:${flip(ct)}`,
      `${prefix}${iv}:${tag}`,
      `${prefix}garbage`,
    ]) {
      expect(() => decryptSecret(tampered, "aad", env(KEY_HEX))).toThrow(SecretDecryptionError);
    }
  });

  it("does not leak details in decryption errors", () => {
    const stored = encryptSecret("x", "aad", env(KEY_HEX));
    try {
      decryptSecret(stored, "wrong", env(KEY_HEX));
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toMatch(/auth|tag|GCM|unsupported/i);
    }
  });

  it("fails closed without a valid key", () => {
    expect(() => encryptSecret("x", "aad", env(undefined))).toThrow(SecretKeyError);
    expect(() => encryptSecret("x", "aad", env(""))).toThrow(SecretKeyError);
    expect(() => encryptSecret("x", "aad", env("too-short"))).toThrow(SecretKeyError);
    expect(() => encryptSecret("x", "aad", env("zz".repeat(32)))).toThrow(SecretKeyError);
    const stored = encryptSecret("x", "aad", env(KEY_HEX));
    expect(() => decryptSecret(stored, "aad", env(undefined))).toThrow(SecretKeyError);
  });

  it("does not treat plaintext as an encrypted envelope", () => {
    expect(isEncrypted("a".repeat(64))).toBe(false);
    expect(() => decryptSecret("a".repeat(64), "aad", env(KEY_HEX))).toThrow(SecretDecryptionError);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockSend } = vi.hoisted(() => ({ mockSend: vi.fn() }));
vi.mock("@/lib/dynamo/client", () => ({
  getDocumentClient: () => ({ send: mockSend }),
  TableNames: { CONFIG: "ollinai-config" },
}));

import { lookupIntegration } from "@/lib/integrations/lookup";
import { sealIntegrationSecret } from "@/lib/integrations/secret";
import { SecretDecryptionError, SecretKeyError } from "@/lib/security/secret-box";

const KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const SECRET = "s".repeat(64);

beforeEach(() => {
  mockSend.mockReset();
  vi.unstubAllEnvs();
  vi.stubEnv("INTEGRATION_SECRET_ENCRYPTION_KEY", KEY);
});

describe("lookupIntegration", () => {
  it("reads an encrypted secret", async () => {
    const enc = sealIntegrationSecret("t1", "i1", SECRET);
    mockSend.mockResolvedValue({ Item: { entityData: { secretKeyEnc: enc } } });
    expect(await lookupIntegration("t1:i1")).toEqual({ tenantId: "t1", integrationId: "i1", secretKey: SECRET });
  });

  it("still reads a legacy plaintext secret", async () => {
    mockSend.mockResolvedValue({ Item: { entityData: { secretKeyHash: SECRET } } });
    expect((await lookupIntegration("t1:i1"))?.secretKey).toBe(SECRET);
  });

  it("legacy plaintext keeps working without an encryption key", async () => {
    vi.stubEnv("INTEGRATION_SECRET_ENCRYPTION_KEY", "");
    mockSend.mockResolvedValue({ Item: { entityData: { secretKeyHash: SECRET } } });
    expect((await lookupIntegration("t1:i1"))?.secretKey).toBe(SECRET);
  });

  it("prefers the encrypted value when both exist", async () => {
    const enc = sealIntegrationSecret("t1", "i1", SECRET);
    mockSend.mockResolvedValue({ Item: { entityData: { secretKeyEnc: enc, secretKeyHash: "old-value" } } });
    expect((await lookupIntegration("t1:i1"))?.secretKey).toBe(SECRET);
  });

  it("rejects a ciphertext copied from another integration", async () => {
    const stolen = sealIntegrationSecret("t1", "other", SECRET);
    mockSend.mockResolvedValue({ Item: { entityData: { secretKeyEnc: stolen } } });
    await expect(lookupIntegration("t1:i1")).rejects.toThrow(SecretDecryptionError);
  });

  it("throws (misconfiguration) when an encrypted secret cannot be read without a key", async () => {
    const enc = sealIntegrationSecret("t1", "i1", SECRET);
    vi.stubEnv("INTEGRATION_SECRET_ENCRYPTION_KEY", "");
    mockSend.mockResolvedValue({ Item: { entityData: { secretKeyEnc: enc } } });
    await expect(lookupIntegration("t1:i1")).rejects.toThrow(SecretKeyError);
  });

  it("returns null for a missing item or an item without a secret", async () => {
    mockSend.mockResolvedValue({});
    expect(await lookupIntegration("t1:i1")).toBeNull();
    mockSend.mockResolvedValue({ Item: { entityData: { name: "no secret" } } });
    expect(await lookupIntegration("t1:i1")).toBeNull();
  });

  it("never queries the database for a malformed key", async () => {
    for (const key of ["", "t1", "t1:i1:extra", ":i1", "t1:", "t 1:i1", "t1:i1#x", "../x:y", `${"a".repeat(65)}:i1`]) {
      expect(await lookupIntegration(key)).toBeNull();
    }
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("reads exactly the tenant-scoped key it was given", async () => {
    mockSend.mockResolvedValue({});
    await lookupIntegration("tenant-A:int-9");
    const input = mockSend.mock.calls[0][0].input;
    expect(input.Key).toEqual({ PK: "TENANT#tenant-A", SK: "INTEGRATION#int-9" });
  });
});

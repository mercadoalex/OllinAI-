import { describe, it, expect, vi, beforeEach } from "vitest";
import { migrateIntegrationItem } from "@/lib/integrations/migrate";
import { getIntegrationSecret } from "@/lib/integrations/secret";

const KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const SECRET = "e".repeat(64);

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("INTEGRATION_SECRET_ENCRYPTION_KEY", KEY);
});

describe("migrateIntegrationItem", () => {
  const legacy = () => ({
    PK: "TENANT#t1",
    SK: "INTEGRATION#i1",
    entityData: { integrationId: "i1", name: "CI", secretKeyHash: SECRET },
  });

  it("encrypts a plaintext secret, removes the plaintext, and keeps the secret usable", () => {
    const result = migrateIntegrationItem(legacy());
    if (result.action !== "migrate") throw new Error("expected migrate");
    const data = result.item.entityData!;
    expect(data.secretKeyHash).toBeUndefined();
    expect(data.secretKeyEnc).toMatch(/^enc:v1:/);
    expect(JSON.stringify(result.item)).not.toContain(SECRET);
    expect(data.name).toBe("CI");
    expect(getIntegrationSecret("t1", "i1", data)).toBe(SECRET);
  });

  it("does not mutate its input", () => {
    const item = legacy();
    migrateIntegrationItem(item);
    expect(item.entityData.secretKeyHash).toBe(SECRET);
  });

  it("is idempotent: an encrypted item is skipped", () => {
    const first = migrateIntegrationItem(legacy());
    if (first.action !== "migrate") throw new Error("expected migrate");
    expect(migrateIntegrationItem(first.item).action).toBe("skip");
  });

  it("removes a leftover plaintext copy next to an encrypted one", () => {
    const first = migrateIntegrationItem(legacy());
    if (first.action !== "migrate") throw new Error("expected migrate");
    const both = { ...first.item, entityData: { ...first.item.entityData!, secretKeyHash: "old" } };
    const result = migrateIntegrationItem(both);
    expect(result.action).toBe("migrate");
    if (result.action === "migrate") expect(result.item.entityData!.secretKeyHash).toBeUndefined();
  });

  it("skips items that are not integrations or have no secret", () => {
    expect(migrateIntegrationItem({ PK: "TENANT#t1", SK: "USER#u1", entityData: { secretKeyHash: SECRET } }).action).toBe("skip");
    expect(migrateIntegrationItem({ PK: "EMAIL_INDEX", SK: "INTEGRATION#i1" }).action).toBe("skip");
    expect(migrateIntegrationItem({ PK: "TENANT#t1", SK: "INTEGRATION#i1", entityData: { name: "x" } }).action).toBe("skip");
  });

  it("binds the ciphertext to the item's own tenant and integration", () => {
    const result = migrateIntegrationItem(legacy());
    if (result.action !== "migrate") throw new Error("expected migrate");
    expect(() => getIntegrationSecret("t1", "other", result.item.entityData!)).toThrow();
  });
});

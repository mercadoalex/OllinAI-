/**
 * The deployment webhook with encrypted and legacy integration secrets, and with
 * indistinguishable failure responses.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { computeSignature } from "@/lib/webhooks/hmac";

const { mockSend } = vi.hoisted(() => ({ mockSend: vi.fn() }));
vi.mock("@/lib/dynamo/client", () => ({
  getDocumentClient: () => ({ send: mockSend }),
  TableNames: { EVENTS: "e", INCIDENTS: "i", METRICS: "m", CONFIG: "ollinai-config", AUDIT: "a" },
}));
vi.mock("@/lib/sqs/client", () => ({ sendMessage: vi.fn().mockResolvedValue("m") }));
vi.mock("@/lib/dynamo/tenant-scope", () => ({
  tenantServiceKey: (t: string, s: string) => `TENANT#${t}#SVC#${s}`,
  tenantDedupKey: (t: string) => `TENANT#${t}#DEDUP`,
  tenantTeamKey: (t: string, team: string) => `TENANT#${t}#TEAM#${team}`,
  tenantConfigKey: (t: string) => `TENANT#${t}`,
  withTenantScope: (_t: string, input: unknown) => input,
}));

import { POST } from "@/app/api/webhooks/deployments/route";
import { sealIntegrationSecret } from "@/lib/integrations/secret";

const KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const SECRET = "c".repeat(64);
const payload = {
  commitShas: ["abc123def456"],
  author: "dev@example.com",
  services: ["api"],
  deploymentTimestamp: "2024-01-15T10:30:00.000Z",
  environment: "production",
};

function request(integration: string, secret: string) {
  const body = JSON.stringify(payload);
  return new NextRequest("http://localhost/api/webhooks/deployments", {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/json",
      "x-ollinai-integration": integration,
      "x-ollinai-signature": computeSignature(secret, body),
    },
  });
}

beforeEach(() => {
  mockSend.mockReset().mockResolvedValue({});
  vi.unstubAllEnvs();
  vi.stubEnv("INTEGRATION_SECRET_ENCRYPTION_KEY", KEY);
});

describe("webhook secret handling", () => {
  it("verifies against an encrypted stored secret", async () => {
    const enc = sealIntegrationSecret("t1", "i1", SECRET);
    mockSend.mockResolvedValueOnce({ Item: { entityData: { secretKeyEnc: enc } } });
    const res = await POST(request("t1:i1", SECRET));
    expect(res.status).not.toBe(401);
    expect(res.status).not.toBe(503);
  });

  it("verifies against a legacy plaintext stored secret", async () => {
    mockSend.mockResolvedValueOnce({ Item: { entityData: { secretKeyHash: SECRET } } });
    const res = await POST(request("t1:i1", SECRET));
    expect(res.status).not.toBe(401);
  });

  it("rejects a signature made with the wrong secret", async () => {
    const enc = sealIntegrationSecret("t1", "i1", SECRET);
    mockSend.mockResolvedValueOnce({ Item: { entityData: { secretKeyEnc: enc } } });
    expect((await POST(request("t1:i1", "d".repeat(64)))).status).toBe(401);
  });

  it("answers an unknown integration exactly like a bad signature", async () => {
    mockSend.mockResolvedValueOnce({}); // unknown integration
    const unknown = await POST(request("t1:ghost", SECRET));
    const enc = sealIntegrationSecret("t1", "i1", SECRET);
    mockSend.mockResolvedValueOnce({ Item: { entityData: { secretKeyEnc: enc } } });
    const wrong = await POST(request("t1:i1", "d".repeat(64)));
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(await unknown.text()).toBe(await wrong.text());
  });

  it("returns 503, not 401, when the stored secret cannot be decrypted", async () => {
    const enc = sealIntegrationSecret("t1", "i1", SECRET);
    vi.stubEnv("INTEGRATION_SECRET_ENCRYPTION_KEY", "");
    mockSend.mockResolvedValueOnce({ Item: { entityData: { secretKeyEnc: enc } } });
    expect((await POST(request("t1:i1", SECRET))).status).toBe(503);
  });
});

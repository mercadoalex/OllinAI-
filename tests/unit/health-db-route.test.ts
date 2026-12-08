import { describe, it, expect, vi } from "vitest";

const { mockSend } = vi.hoisted(() => ({ mockSend: vi.fn() }));
vi.mock("@/lib/dynamo/client", () => ({
  getDocumentClient: () => ({ send: mockSend }),
  TableNames: { EVENTS: "ollinai-events" },
}));

import { GET } from "@/app/api/health/db/route";

describe("GET /api/health/db (public)", () => {
  it("returns only a status and never touches the database", async () => {
    vi.stubEnv("AWS_ACCESS_KEY_ID", "AKIAEXAMPLEEXAMPLE1");
    vi.stubEnv("AWS_REGION", "us-east-1");
    vi.stubEnv("DEFAULT_TENANT_ID", "tenant-secret-id");

    const res = await GET();
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ status: "ok" });
    for (const leak of ["AKIA", "us-east-1", "tenant-secret-id", "keyPrefix", "tenantId"]) {
      expect(text).not.toContain(leak);
    }
    expect(mockSend).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});

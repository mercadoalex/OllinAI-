import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

vi.mock("@/lib/middleware/authorize", () => ({
  withAuthorization: vi.fn(),
}));

import { withAuthorization } from "@/lib/middleware/authorize";
import { GET, PUT, DELETE } from "./route";

const mockAuth = vi.mocked(withAuthorization);
const ADMIN = {
  session: { userId: "u1", tenantId: "t1", role: "tenant_admin", teamIds: [], expiresAt: new Date(Date.now() + 3600000) },
};

function createRequest(method: string, url: string, body?: unknown): NextRequest {
  const init: { method: string; body?: string; headers?: Record<string, string> } = { method };
  if (body) {
    init.body = JSON.stringify(body);
    init.headers = { "Content-Type": "application/json" };
  }
  return new NextRequest(new URL(url, "http://localhost:3000"), init);
}

function enable(name: string) {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("OLLINAI_ENABLE_STUB_ROUTES", name);
}

beforeEach(() => {
  mockAuth.mockReset();
  mockAuth.mockResolvedValue(ADMIN as never);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Data Residency Configuration API (stub enabled)", () => {
  beforeEach(() => enable("residency"));
  describe("GET /api/settings/residency", () => {
    it("should return current config", async () => {
      const req = createRequest(
        "GET",
        "http://localhost:3000/api/settings/residency"
      );
      const res = await GET(req);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data).toHaveProperty("enabled");
      expect(data).toHaveProperty("status");
    });
  });

  describe("PUT /api/settings/residency", () => {
    it("should accept valid configuration", async () => {
      const body = {
        s3BucketArn: "arn:aws:s3:::my-tenant-bucket",
        s3BucketRegion: "us-west-2",
        crossAccountRoleArn: "arn:aws:iam::123456789012:role/OllinAIRole",
        externalId: "secure-external-id-123",
      };
      const req = createRequest(
        "PUT",
        "http://localhost:3000/api/settings/residency",
        body
      );
      const res = await PUT(req);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.enabled).toBe(true);
      expect(data.status).toBe("active");
      expect(data.validatedAt).toBeTruthy();
    });

    it("should reject invalid S3 ARN", async () => {
      const body = {
        s3BucketArn: "not-an-arn",
        s3BucketRegion: "us-west-2",
        crossAccountRoleArn: "arn:aws:iam::123456789012:role/Role",
        externalId: "ext-id-123",
      };
      const req = createRequest(
        "PUT",
        "http://localhost:3000/api/settings/residency",
        body
      );
      const res = await PUT(req);
      expect(res.status).toBe(400);
    });

    it("should reject invalid region", async () => {
      const body = {
        s3BucketArn: "arn:aws:s3:::bucket",
        s3BucketRegion: "invalid-region",
        crossAccountRoleArn: "arn:aws:iam::123456789012:role/Role",
        externalId: "ext-id-123",
      };
      const req = createRequest(
        "PUT",
        "http://localhost:3000/api/settings/residency",
        body
      );
      const res = await PUT(req);
      expect(res.status).toBe(400);
    });

    it("should reject short external ID", async () => {
      const body = {
        s3BucketArn: "arn:aws:s3:::bucket",
        s3BucketRegion: "us-west-2",
        crossAccountRoleArn: "arn:aws:iam::123456789012:role/Role",
        externalId: "ab",
      };
      const req = createRequest(
        "PUT",
        "http://localhost:3000/api/settings/residency",
        body
      );
      const res = await PUT(req);
      expect(res.status).toBe(400);
    });

    it("should reject missing required fields", async () => {
      const body = { s3BucketArn: "arn:aws:s3:::bucket" };
      const req = createRequest(
        "PUT",
        "http://localhost:3000/api/settings/residency",
        body
      );
      const res = await PUT(req);
      expect(res.status).toBe(400);
    });
  });

  describe("DELETE /api/settings/residency", () => {
    it("should disable data residency", async () => {
      const req = createRequest(
        "DELETE",
        "http://localhost:3000/api/settings/residency"
      );
      const res = await DELETE(req);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.enabled).toBe(false);
    });
  });
});

describe("Residency stub gating", () => {
  describe("GET", () => {
    const call = () => GET(createRequest("GET", "http://localhost:3000/api/settings/residency"));

    it("returns 501 by default and never calls auth", async () => {
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("OLLINAI_ENABLE_STUB_ROUTES", "");
      const res = await call();
      expect(res.status).toBe(501);
      expect((await res.json()).error).toBe("not_implemented");
      expect(mockAuth).not.toHaveBeenCalled();
    });

    it("returns 501 in production even when the flag is set", async () => {
      enable("all");
      vi.stubEnv("NODE_ENV", "production");
      expect((await call()).status).toBe(501);
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("VERCEL_ENV", "production");
      expect((await call()).status).toBe(501);
      expect(mockAuth).not.toHaveBeenCalled();
    });

    it("returns 501 when only another route is enabled", async () => {
      enable("rules");
      expect((await call()).status).toBe(501);
    });

    it("returns 401 when enabled but unauthenticated", async () => {
      enable("residency");
      mockAuth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
      expect((await call()).status).toBe(401);
    });

    it("returns 403 when enabled and the role lacks permission", async () => {
      enable("residency");
      mockAuth.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
      expect((await call()).status).toBe(403);
    });

    it("checks settings:read and marks the response simulated when enabled", async () => {
      enable("residency");
      const res = await call();
      expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { resource: "settings", permission: "read" });
      expect(res.status).toBeLessThan(500);
      expect(res.headers.get("X-OllinAI-Stub")).toBe("true");
      expect((await res.json()).simulated).toBe(true);
    });
  });
  describe("PUT", () => {
    const call = () => PUT(createRequest("PUT", "http://localhost:3000/api/settings/residency", {"s3BucketArn": "arn:aws:s3:::b", "s3BucketRegion": "us-west-2", "crossAccountRoleArn": "arn:aws:iam::123456789012:role/R", "externalId": "ext-id-123"}));

    it("returns 501 by default and never calls auth", async () => {
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("OLLINAI_ENABLE_STUB_ROUTES", "");
      const res = await call();
      expect(res.status).toBe(501);
      expect((await res.json()).error).toBe("not_implemented");
      expect(mockAuth).not.toHaveBeenCalled();
    });

    it("returns 501 in production even when the flag is set", async () => {
      enable("all");
      vi.stubEnv("NODE_ENV", "production");
      expect((await call()).status).toBe(501);
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("VERCEL_ENV", "production");
      expect((await call()).status).toBe(501);
      expect(mockAuth).not.toHaveBeenCalled();
    });

    it("returns 501 when only another route is enabled", async () => {
      enable("rules");
      expect((await call()).status).toBe(501);
    });

    it("returns 401 when enabled but unauthenticated", async () => {
      enable("residency");
      mockAuth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
      expect((await call()).status).toBe(401);
    });

    it("returns 403 when enabled and the role lacks permission", async () => {
      enable("residency");
      mockAuth.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
      expect((await call()).status).toBe(403);
    });

    it("checks settings:update and marks the response simulated when enabled", async () => {
      enable("residency");
      const res = await call();
      expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { resource: "settings", permission: "update" });
      expect(res.status).toBeLessThan(500);
      expect(res.headers.get("X-OllinAI-Stub")).toBe("true");
      expect((await res.json()).simulated).toBe(true);
    });
  });
  describe("DELETE", () => {
    const call = () => DELETE(createRequest("DELETE", "http://localhost:3000/api/settings/residency"));

    it("returns 501 by default and never calls auth", async () => {
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("OLLINAI_ENABLE_STUB_ROUTES", "");
      const res = await call();
      expect(res.status).toBe(501);
      expect((await res.json()).error).toBe("not_implemented");
      expect(mockAuth).not.toHaveBeenCalled();
    });

    it("returns 501 in production even when the flag is set", async () => {
      enable("all");
      vi.stubEnv("NODE_ENV", "production");
      expect((await call()).status).toBe(501);
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("VERCEL_ENV", "production");
      expect((await call()).status).toBe(501);
      expect(mockAuth).not.toHaveBeenCalled();
    });

    it("returns 501 when only another route is enabled", async () => {
      enable("rules");
      expect((await call()).status).toBe(501);
    });

    it("returns 401 when enabled but unauthenticated", async () => {
      enable("residency");
      mockAuth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
      expect((await call()).status).toBe(401);
    });

    it("returns 403 when enabled and the role lacks permission", async () => {
      enable("residency");
      mockAuth.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
      expect((await call()).status).toBe(403);
    });

    it("checks settings:update and marks the response simulated when enabled", async () => {
      enable("residency");
      const res = await call();
      expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { resource: "settings", permission: "update" });
      expect(res.status).toBeLessThan(500);
      expect(res.headers.get("X-OllinAI-Stub")).toBe("true");
      expect((await res.json()).simulated).toBe(true);
    });
  });
});

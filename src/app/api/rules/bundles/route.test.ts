import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

vi.mock("@/lib/middleware/authorize", () => ({
  withAuthorization: vi.fn(),
}));

import { withAuthorization } from "@/lib/middleware/authorize";
import { GET, POST } from "./route";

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

describe("Bundles API (stub enabled)", () => {
  beforeEach(() => enable("bundles"));

  it("lists the active bundle", async () => {
    const res = await GET(createRequest("GET", "/api/rules/bundles"));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toHaveLength(1);
  });

  it("rejects publication without categories", async () => {
    const res = await POST(createRequest("POST", "/api/rules/bundles", {}));
    expect(res.status).toBe(400);
  });

  it("accepts publication with categories", async () => {
    const res = await POST(createRequest("POST", "/api/rules/bundles", { categories: ["a"] }));
    expect(res.status).toBe(201);
  });
});

describe("Bundles stub gating", () => {
  describe("GET", () => {
    const call = () => GET(createRequest("GET", "http://localhost:3000/api/rules/bundles"));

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
      enable("bundles");
      mockAuth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
      expect((await call()).status).toBe(401);
    });

    it("returns 403 when enabled and the role lacks permission", async () => {
      enable("bundles");
      mockAuth.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
      expect((await call()).status).toBe(403);
    });

    it("checks settings:read and marks the response simulated when enabled", async () => {
      enable("bundles");
      const res = await call();
      expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { resource: "settings", permission: "read" });
      expect(res.status).toBeLessThan(500);
      expect(res.headers.get("X-OllinAI-Stub")).toBe("true");
      expect((await res.json()).simulated).toBe(true);
    });
  });
  describe("POST", () => {
    const call = () => POST(createRequest("POST", "http://localhost:3000/api/rules/bundles", {"categories": ["a"]}));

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
      enable("bundles");
      mockAuth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
      expect((await call()).status).toBe(401);
    });

    it("returns 403 when enabled and the role lacks permission", async () => {
      enable("bundles");
      mockAuth.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
      expect((await call()).status).toBe(403);
    });

    it("checks settings:create and marks the response simulated when enabled", async () => {
      enable("bundles");
      const res = await call();
      expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { resource: "settings", permission: "create" });
      expect(res.status).toBeLessThan(500);
      expect(res.headers.get("X-OllinAI-Stub")).toBe("true");
      expect((await res.json()).simulated).toBe(true);
    });
  });
});

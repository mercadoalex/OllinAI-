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
import { detectAnomalies, generateRootCauseRanking } from "@/lib/predictions/prediction-logic";

describe("Predictions API Logic", () => {
  describe("detectAnomalies", () => {
    it("should not flag anomaly with insufficient data", () => {
      const result = detectAnomalies([0.3, 0.4, 0.35], 0.9);
      expect(result.isAnomaly).toBe(false);
    });

    it("should detect anomaly beyond 3σ", () => {
      // Tight cluster around 0.3, then a score of 0.95
      const scores = [0.30, 0.31, 0.29, 0.30, 0.32, 0.31, 0.29, 0.30, 0.31, 0.30];
      const result = detectAnomalies(scores, 0.95);
      expect(result.isAnomaly).toBe(true);
      expect(result.deviation).toBeGreaterThan(3);
    });

    it("should not flag normal variation", () => {
      const scores = [0.3, 0.35, 0.28, 0.32, 0.4, 0.38, 0.33, 0.35, 0.31, 0.37];
      const result = detectAnomalies(scores, 0.36);
      expect(result.isAnomaly).toBe(false);
    });

    it("should handle all identical scores", () => {
      const scores = [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
      const same = detectAnomalies(scores, 0.5);
      expect(same.isAnomaly).toBe(false);

      const different = detectAnomalies(scores, 0.6);
      expect(different.isAnomaly).toBe(true);
    });
  });

  describe("generateRootCauseRanking", () => {
    it("should return top 3 deployments ranked by score", () => {
      const predictions = [
        { eventId: "e1", score: 0.9, factors: ["high_cfr"] },
        { eventId: "e2", score: 0.7, factors: ["timing"] },
        { eventId: "e3", score: 0.5, factors: ["change_size"] },
        { eventId: "e4", score: 0.3, factors: [] },
      ];
      const ranking = generateRootCauseRanking(predictions);
      expect(ranking).toHaveLength(3);
      expect(ranking[0].deploymentId).toBe("e1");
      expect(ranking[0].confidence).toBeGreaterThan(ranking[1].confidence);
      expect(ranking[1].confidence).toBeGreaterThan(ranking[2].confidence);
    });

    it("should handle fewer than 3 predictions", () => {
      const predictions = [{ eventId: "e1", score: 0.8, factors: ["cfr"] }];
      const ranking = generateRootCauseRanking(predictions);
      expect(ranking).toHaveLength(1);
    });

    it("should include causal patterns from factors", () => {
      const predictions = [
        { eventId: "e1", score: 0.9, factors: ["high_cfr", "large_change"] },
      ];
      const ranking = generateRootCauseRanking(predictions);
      expect(ranking[0].causalPattern).toContain("high_cfr");
      expect(ranking[0].causalPattern).toContain("large_change");
    });
  });
});

describe("Predictions API (stub enabled)", () => {
  beforeEach(() => enable("predictions"));

  it("rejects POST without eventId and serviceId", async () => {
    const res = await POST(createRequest("POST", "/api/predictions", {}));
    expect(res.status).toBe(400);
  });

  it("returns a simulated prediction", async () => {
    const res = await POST(createRequest("POST", "/api/predictions", { eventId: "e", serviceId: "s" }));
    expect(res.status).toBe(200);
    expect((await res.json()).predictionScore).toBe(0.72);
  });
});

describe("Predictions stub gating", () => {
  describe("GET", () => {
    const call = () => GET(createRequest("GET", "http://localhost:3000/api/predictions"));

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
      enable("predictions");
      mockAuth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
      expect((await call()).status).toBe(401);
    });

    it("returns 403 when enabled and the role lacks permission", async () => {
      enable("predictions");
      mockAuth.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
      expect((await call()).status).toBe(403);
    });

    it("checks metrics:read and marks the response simulated when enabled", async () => {
      enable("predictions");
      const res = await call();
      expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { resource: "metrics", permission: "read" });
      expect(res.status).toBeLessThan(500);
      expect(res.headers.get("X-OllinAI-Stub")).toBe("true");
      expect((await res.json()).simulated).toBe(true);
    });
  });
  describe("POST", () => {
    const call = () => POST(createRequest("POST", "http://localhost:3000/api/predictions", {"eventId": "e", "serviceId": "s"}));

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
      enable("predictions");
      mockAuth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
      expect((await call()).status).toBe(401);
    });

    it("returns 403 when enabled and the role lacks permission", async () => {
      enable("predictions");
      mockAuth.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
      expect((await call()).status).toBe(403);
    });

    it("checks metrics:read and marks the response simulated when enabled", async () => {
      enable("predictions");
      const res = await call();
      expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { resource: "metrics", permission: "read" });
      expect(res.status).toBeLessThan(500);
      expect(res.headers.get("X-OllinAI-Stub")).toBe("true");
      expect((await res.json()).simulated).toBe(true);
    });
  });
});

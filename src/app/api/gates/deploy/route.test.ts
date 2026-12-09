import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

vi.mock("@/lib/middleware/authorize", () => ({
  withAuthorization: vi.fn(),
}));

import { withAuthorization } from "@/lib/middleware/authorize";
import { POST } from "./route";
import {
  combineScores,
  makeGateDecision,
  evaluateGate,
  generateMitigations,
  type GateRequest,
} from "@/lib/gates/gate-logic";

describe("Deployment Gate API", () => {
  describe("combineScores", () => {
    it("should weight prediction more than risk", () => {
      const result = combineScores(0.8, 0.4);
      // 0.8 * 0.6 + 0.4 * 0.4 = 0.48 + 0.16 = 0.64
      expect(result).toBeCloseTo(0.64);
    });

    it("should cap at 1.0", () => {
      const result = combineScores(1.0, 1.0);
      expect(result).toBeLessThanOrEqual(1.0);
    });

    it("should return 0 for zero scores", () => {
      expect(combineScores(0, 0)).toBe(0);
    });
  });

  describe("makeGateDecision", () => {
    const thresholds = { warnThreshold: 0.5, blockThreshold: 0.8 };

    it("should proceed below warn threshold", () => {
      expect(makeGateDecision(0.3, thresholds)).toBe("proceed");
    });

    it("should warn at warn threshold", () => {
      expect(makeGateDecision(0.5, thresholds)).toBe("warn");
    });

    it("should warn between thresholds", () => {
      expect(makeGateDecision(0.7, thresholds)).toBe("warn");
    });

    it("should block above block threshold", () => {
      expect(makeGateDecision(0.85, thresholds)).toBe("block");
    });

    it("should block at threshold boundary", () => {
      expect(makeGateDecision(0.801, thresholds)).toBe("block");
    });
  });

  describe("generateMitigations", () => {
    it("should suggest canary for high failure rate", () => {
      const mitigations = generateMitigations(["high_failure_rate"], "high");
      expect(mitigations).toContain("Add canary deployment to reduce blast radius");
    });

    it("should suggest splitting for large change", () => {
      const mitigations = generateMitigations(["large_change_size"], "medium");
      expect(mitigations).toContain(
        "Break deployment into smaller, reviewable chunks"
      );
    });

    it("should include rollback plan for critical", () => {
      const mitigations = generateMitigations([], "critical");
      expect(mitigations).toContain("Consider rollback plan before proceeding");
    });

    it("should return fallback for unknown factors", () => {
      const mitigations = generateMitigations([], "low");
      expect(mitigations.length).toBeGreaterThan(0);
    });
  });

  describe("evaluateGate", () => {
    it("should proceed for low-risk deployment", () => {
      const request: GateRequest = {
        serviceId: "svc-1",
        eventId: "evt-1",
        predictionScore: 0.2,
        riskScore: 0.1,
        riskSeverity: "low",
        contributingFactors: [],
      };
      const result = evaluateGate(request);
      expect(result.decision).toBe("proceed");
      expect(result.mitigations).toBeUndefined();
    });

    it("should block for high-risk deployment", () => {
      const request: GateRequest = {
        serviceId: "svc-1",
        eventId: "evt-1",
        predictionScore: 0.95,
        riskScore: 0.9,
        riskSeverity: "critical",
        contributingFactors: ["high_failure_rate"],
      };
      const result = evaluateGate(request);
      expect(result.decision).toBe("block");
      expect(result.mitigations).toBeDefined();
      expect(result.mitigations!.length).toBeGreaterThan(0);
    });

    it("should respect custom thresholds", () => {
      const request: GateRequest = {
        serviceId: "svc-1",
        eventId: "evt-1",
        predictionScore: 0.6,
        riskScore: 0.5,
        riskSeverity: "medium",
        contributingFactors: [],
        customThresholds: {
          warnThreshold: 0.3,
          blockThreshold: 0.5,
        },
      };
      const result = evaluateGate(request);
      // Combined = 0.6*0.6 + 0.5*0.4 = 0.36 + 0.2 = 0.56, block threshold 0.5 -> block
      expect(result.decision).toBe("block");
    });

    it("should include evaluatedAt timestamp", () => {
      const request: GateRequest = {
        serviceId: "svc-1",
        eventId: "evt-1",
        predictionScore: 0.3,
        riskScore: 0.2,
        riskSeverity: "low",
      };
      const result = evaluateGate(request);
      expect(result.evaluatedAt).toBeTruthy();
      expect(new Date(result.evaluatedAt).getTime()).not.toBeNaN();
    });
  });
});

describe("POST /api/gates/deploy route", () => {
  const mockAuth = vi.mocked(withAuthorization);
  const valid = { serviceId: "s", eventId: "e", predictionScore: 0.2, riskScore: 0.2 };
  const call = (body: unknown) =>
    POST(
      new NextRequest(new URL("http://localhost:3000/api/gates/deploy"), {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      })
    );

  beforeEach(() => {
    mockAuth.mockReset();
    mockAuth.mockResolvedValue({
      session: { userId: "u", tenantId: "t", role: "tenant_admin", teamIds: [], expiresAt: new Date(Date.now() + 3600000) },
    } as never);
  });

  it("returns 401 without a session and does not evaluate", async () => {
    mockAuth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    const res = await call(valid);
    expect(res.status).toBe(401);
    expect((await res.json()).decision).toBeUndefined();
  });

  it("returns 403 for a viewer", async () => {
    mockAuth.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    expect((await call(valid)).status).toBe(403);
  });

  it("returns 200 with a decision for an admin and checks deployment_event:create", async () => {
    const res = await call(valid);
    expect(res.status).toBe(200);
    expect((await res.json()).decision).toBe("proceed");
    expect(mockAuth).toHaveBeenCalledWith(expect.anything(), {
      resource: "deployment_event",
      permission: "create",
    });
  });

  it("keeps validation for missing ids and non-numeric scores", async () => {
    expect((await call({ predictionScore: 0.1, riskScore: 0.1 })).status).toBe(400);
    expect((await call({ ...valid, riskScore: "x" })).status).toBe(400);
  });
});

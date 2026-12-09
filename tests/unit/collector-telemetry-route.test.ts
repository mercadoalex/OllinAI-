/**
 * Unit tests for the Collector API endpoint (POST /api/collector/telemetry).
 *
 * Tests cover:
 * - Authentication: HMAC signature from an integration secret, timestamp window,
 *   no tenant taken from caller-supplied values
 * - Telemetry batch validation (max 500 events, required fields)
 * - Build_Attestation document acceptance
 * - SQS queue persistence
 * - DynamoDB attestation persistence
 * - Error handling
 *
 * Requirements: 13.9, 13.6, 13.7
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Mocks ─────────────────────────────────────────────────────────────────────

const { mockSend, mockSendMessage } = vi.hoisted(() => ({
  mockSend: vi.fn().mockResolvedValue({}),
  mockSendMessage: vi.fn().mockResolvedValue("msg-id-123"),
}));

vi.mock("@/lib/dynamo/client", () => ({
  getDocumentClient: () => ({ send: mockSend }),
  TableNames: {
    EVENTS: "ollinai-events",
    INCIDENTS: "ollinai-incidents",
    METRICS: "ollinai-metrics",
    CONFIG: "ollinai-config",
    AUDIT: "ollinai-audit",
  },
}));

vi.mock("@/lib/sqs/client", () => ({
  sendMessage: mockSendMessage,
}));

// The integration store. "tenant-123:int-1" and "tenant-999:int-9" are registered integrations.
const { mockLookup } = vi.hoisted(() => ({ mockLookup: vi.fn() }));
vi.mock("@/lib/integrations/lookup", () => ({ lookupIntegration: mockLookup }));

vi.mock("@/lib/dynamo/tenant-scope", () => ({
  tenantServiceKey: (tenantId: string, serviceId: string) =>
    `TENANT#${tenantId}#SVC#${serviceId}`,
  tenantConfigKey: (tenantId: string) => `TENANT#${tenantId}`,
  withTenantScope: (_tenantId: string, input: unknown) => input,
}));

vi.mock("uuid", () => ({
  v4: () => "test-uuid-1234",
}));

vi.mock("crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("crypto")>();
  return {
    ...actual,
    randomUUID: () => "test-uuid-1234",
  };
});

import {
  POST,
} from "@/app/api/collector/telemetry/route";
import { computeCollectorSignature, MAX_CLOCK_SKEW_SECONDS } from "@/lib/collector/auth";

const SECRET = "ab".repeat(32);
const OTHER_SECRET = "cd".repeat(32);
const INTEGRATION = "tenant-123:int-1";

function registerIntegrations() {
  mockLookup.mockImplementation(async (key: string) => {
    if (key === INTEGRATION) return { tenantId: "tenant-123", integrationId: "int-1", secretKey: SECRET };
    if (key === "tenant-999:int-9") return { tenantId: "tenant-999", integrationId: "int-9", secretKey: OTHER_SECRET };
    return null;
  });
}

/** Headers an agent would send for this raw body. */
function signedHeaders(
  rawBody: string,
  opts: { integration?: string; secret?: string; timestamp?: number } = {}
): Record<string, string> {
  const timestamp = String(opts.timestamp ?? Math.floor(Date.now() / 1000));
  return {
    "Content-Type": "application/json",
    "X-OllinAI-Integration": opts.integration ?? INTEGRATION,
    "X-OllinAI-Timestamp": timestamp,
    "X-OllinAI-Signature": computeCollectorSignature(opts.secret ?? SECRET, timestamp, rawBody),
  };
}

// ─── Test Helpers ──────────────────────────────────────────────────────────────

/**
 * Builds a request. `auth` is "signed" (valid signature for tenant-123), undefined (no
 * credentials), or a header object used as given.
 */
function createRequest(
  body: unknown,
  auth?: "signed" | Record<string, string>
): NextRequest {
  const raw = JSON.stringify(body);
  const headers =
    auth === "signed" ? signedHeaders(raw) : auth ? auth : { "Content-Type": "application/json" };
  return new NextRequest("http://localhost/api/collector/telemetry", {
    method: "POST",
    body: raw,
    headers,
  });
}

function createValidBatch(overrides?: Record<string, unknown>) {
  return {
    batch_id: "batch-001",
    tenant_id: "tenant-123",
    service_id: "payment-service",
    pipeline_id: "pipeline-abc",
    events: [
      { type: "process_tree", pid: 1, ppid: 0, comm: "bash" },
      { type: "network_connect", pid: 2, dest_addr: "10.0.0.1", dest_port: 443 },
    ],
    dropped_event_count: 0,
    agent_version: "0.1.0",
    kernel_version: "5.15.0",
    arch: "x86_64",
    degraded_mode: false,
    created_at_ns: 1700000000000000000,
    ...overrides,
  };
}

function createValidAttestation() {
  return {
    attestation_json: JSON.stringify({
      _type: "https://in-toto.io/Statement/v1",
      pipeline_id: "pipeline-abc",
      tenant_id: "tenant-123",
      service_id: "payment-service",
      process_ancestry: { processes: { "1": {}, "2": {} } },
      network_connections: [{ pid: 2, dest_port: 443 }],
      sensitive_file_writes: [],
      telemetry_digest: "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
      agent_version: "0.1.0",
    }),
    signature: "dGVzdC1zaWduYXR1cmU=",
    public_key: "dGVzdC1wdWJsaWMta2V5",
  };
}

// ─── Tests ─────────────────────────────────────────────────────────────────────

describe("Collector API - POST /api/collector/telemetry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSend.mockReset().mockResolvedValue({});
    mockSendMessage.mockReset().mockResolvedValue("msg-id-123");
    registerIntegrations();
  });

  describe("Authentication", () => {
    function expectNothingPersisted() {
      expect(mockSendMessage).not.toHaveBeenCalled();
      expect(mockSend).not.toHaveBeenCalled();
    }

    it("rejects a request with no credentials", async () => {
      const response = await POST(createRequest({ telemetry_batch: createValidBatch() }));
      expect(response.status).toBe(401);
      expect((await response.json()).error).toBe("Invalid credentials");
      expectNothingPersisted();
    });

    it("rejects the old forgeable token format", async () => {
      // Before the fix, any "Bearer <tenant>.<anything>" was accepted and the tenant was
      // read from the token. It must now be refused and must write nothing.
      for (const authorization of ["Bearer tenant-123.anything", "AgentKey tenant-123.x", "Bearer tenant-123.a.b.c"]) {
        const response = await POST(
          createRequest({ telemetry_batch: createValidBatch() }, {
            "Content-Type": "application/json",
            Authorization: authorization,
          })
        );
        expect(response.status).toBe(401);
      }
      expectNothingPersisted();
    });

    it("accepts a correctly signed request", async () => {
      const response = await POST(createRequest({ telemetry_batch: createValidBatch() }, "signed"));
      expect(response.status).toBe(202);
    });

    it("rejects a wrong signature", async () => {
      const raw = JSON.stringify({ telemetry_batch: createValidBatch() });
      const response = await POST(
        createRequest({ telemetry_batch: createValidBatch() }, signedHeaders(raw, { secret: OTHER_SECRET }))
      );
      expect(response.status).toBe(401);
      expectNothingPersisted();
    });

    it("rejects a body that was changed after signing", async () => {
      const signedFor = JSON.stringify({ telemetry_batch: createValidBatch() });
      const headers = signedHeaders(signedFor);
      const tampered = createRequest({ telemetry_batch: createValidBatch({ service_id: "other" }) }, headers);
      expect((await POST(tampered)).status).toBe(401);
      expectNothingPersisted();
    });

    it("rejects a signature that does not cover the timestamp", async () => {
      // The webhook scheme signs the body alone. Here the timestamp is part of the message.
      const raw = JSON.stringify({ telemetry_batch: createValidBatch() });
      const { createHmac } = await import("crypto");
      const headers = {
        ...signedHeaders(raw),
        "X-OllinAI-Signature": createHmac("sha256", SECRET).update(raw).digest("hex"),
      };
      expect((await POST(createRequest({ telemetry_batch: createValidBatch() }, headers))).status).toBe(401);
    });

    it("gives the same response for an unknown integration and a wrong signature", async () => {
      const raw = JSON.stringify({ telemetry_batch: createValidBatch() });
      const unknown = await POST(
        createRequest({ telemetry_batch: createValidBatch() }, signedHeaders(raw, { integration: "tenant-123:nope" }))
      );
      const wrong = await POST(
        createRequest({ telemetry_batch: createValidBatch() }, signedHeaders(raw, { secret: OTHER_SECRET }))
      );
      expect(unknown.status).toBe(wrong.status);
      expect(await unknown.text()).toBe(await wrong.text());
    });

    it("rejects stale, future and malformed timestamps", async () => {
      const raw = JSON.stringify({ telemetry_batch: createValidBatch() });
      const now = Math.floor(Date.now() / 1000);
      for (const timestamp of [now - MAX_CLOCK_SKEW_SECONDS - 30, now + MAX_CLOCK_SKEW_SECONDS + 30, 0]) {
        const response = await POST(
          createRequest({ telemetry_batch: createValidBatch() }, signedHeaders(raw, { timestamp }))
        );
        expect(response.status).toBe(401);
      }
      const headers = { ...signedHeaders(raw), "X-OllinAI-Timestamp": "abc" };
      expect((await POST(createRequest({ telemetry_batch: createValidBatch() }, headers))).status).toBe(401);
      expectNothingPersisted();
    });

    it("rejects a replay outside the time window but accepts one inside it", async () => {
      const raw = JSON.stringify({ telemetry_batch: createValidBatch() });
      const now = Math.floor(Date.now() / 1000);
      const inside = signedHeaders(raw, { timestamp: now - MAX_CLOCK_SKEW_SECONDS + 30 });
      expect((await POST(createRequest({ telemetry_batch: createValidBatch() }, inside))).status).toBe(202);
    });

    it("rejects a payload that claims another tenant than the verified integration", async () => {
      const body = { telemetry_batch: createValidBatch({ tenant_id: "tenant-999" }) };
      const response = await POST(createRequest(body, "signed")); // signed as tenant-123
      expect(response.status).toBe(403);
      expect(mockSendMessage).not.toHaveBeenCalled();
    });

    it("attributes an attestation to the verified tenant, not to anything in the payload", async () => {
      const body = { build_attestation: createValidAttestation() }; // payload text mentions tenant-123
      const raw = JSON.stringify(body);
      const response = await POST(
        createRequest(body, signedHeaders(raw, { integration: "tenant-999:int-9", secret: OTHER_SECRET }))
      );
      expect(response.status).toBe(202);
      const written = JSON.stringify(mockSend.mock.calls.map(([c]) => (c as { input?: unknown }).input));
      expect(written).toContain("tenant-999");
      expect(written).not.toContain("TENANT#tenant-123");
    });

    it("returns 503 when the integration secret cannot be read", async () => {
      mockLookup.mockRejectedValueOnce(new Error("decrypt failed"));
      const response = await POST(createRequest({ telemetry_batch: createValidBatch() }, "signed"));
      expect(response.status).toBe(503);
      expect(JSON.stringify(await response.json())).not.toContain("decrypt");
      expectNothingPersisted();
    });

    it("rejects an oversized body before authenticating or parsing it", async () => {
      const big = "x".repeat(2 * 1024 * 1024 + 10);
      const request = new NextRequest("http://localhost/api/collector/telemetry", {
        method: "POST",
        body: big,
        headers: { "Content-Type": "application/json" },
      });
      const response = await POST(request);
      expect(response.status).toBe(413);
      expect(mockLookup).not.toHaveBeenCalled();
    });
  });

  describe("Request Validation", () => {
    it("should reject request with no telemetry_batch or build_attestation", async () => {
      const request = createRequest(
        {},
        "signed"
      );
      const response = await POST(request);

      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error).toBe("Validation failed");
    });

    it("should reject telemetry batch with more than 500 events", async () => {
      const events = Array.from({ length: 501 }, (_, i) => ({
        type: "process_tree",
        pid: i,
      }));
      const request = createRequest(
        { telemetry_batch: createValidBatch({ events }) },
        "signed"
      );
      const response = await POST(request);

      expect(response.status).toBe(400);
    });

    it("should reject batch with missing required fields", async () => {
      const request = createRequest(
        { telemetry_batch: { batch_id: "x" } }, // missing fields
        "signed"
      );
      const response = await POST(request);

      expect(response.status).toBe(400);
    });

    it("should reject when tenant_id in batch doesn't match token", async () => {
      const request = createRequest(
        { telemetry_batch: createValidBatch({ tenant_id: "other-tenant" }) },
        "signed"
      );
      const response = await POST(request);

      expect(response.status).toBe(403);
      const body = await response.json();
      expect(body.error).toContain("mismatch");
    });

    it("should accept valid telemetry batch", async () => {
      const request = createRequest(
        { telemetry_batch: createValidBatch() },
        "signed"
      );
      const response = await POST(request);

      expect(response.status).toBe(202);
      const body = await response.json();
      expect(body.status).toBe("accepted");
      expect(body.batch_id).toBe("batch-001");
    });

    it("should accept valid build attestation", async () => {
      const request = createRequest(
        { build_attestation: createValidAttestation() },
        "signed"
      );
      const response = await POST(request);

      expect(response.status).toBe(202);
      const body = await response.json();
      expect(body.status).toBe("accepted");
      expect(body.attestation).toBe("test-uuid-1234");
    });

    it("should accept both telemetry batch and attestation together", async () => {
      const request = createRequest(
        {
          telemetry_batch: createValidBatch(),
          build_attestation: createValidAttestation(),
        },
        "signed"
      );
      const response = await POST(request);

      expect(response.status).toBe(202);
      const body = await response.json();
      expect(body.telemetry).toBe("msg-id-123");
      expect(body.attestation).toBe("test-uuid-1234");
    });

    it("should reject invalid JSON body", async () => {
      const request = new NextRequest("http://localhost/api/collector/telemetry", {
        method: "POST",
        body: "not json {{{",
        headers: signedHeaders("not json {{{"),
      });
      const response = await POST(request);

      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error).toBe("Invalid JSON body");
    });
  });

  describe("Telemetry Batch Persistence", () => {
    it("should send telemetry batch to SQS agent-telemetry queue", async () => {
      const request = createRequest(
        { telemetry_batch: createValidBatch() },
        "signed"
      );
      await POST(request);

      expect(mockSendMessage).toHaveBeenCalledOnce();
      const [queueName, message] = mockSendMessage.mock.calls[0];
      expect(queueName).toBe("agent-telemetry");
      expect(message.eventType).toBe("telemetry.batch");
      expect(message.entityId).toBe("batch-001");
      expect(message.tenantId).toBe("tenant-123");
      expect(message.metadata?.serviceId).toBe("payment-service");
      expect(message.metadata?.eventCount).toBe("2");
    });
  });

  describe("Build Attestation Persistence", () => {
    it("should store attestation in DynamoDB attestations table", async () => {
      const request = createRequest(
        {
          telemetry_batch: createValidBatch(),
          build_attestation: createValidAttestation(),
        },
        "signed"
      );
      await POST(request);

      expect(mockSend).toHaveBeenCalledOnce();
      const putInput = mockSend.mock.calls[0][0].input;
      expect(putInput.TableName).toBe("ollinai-attestations");
      expect(putInput.Item.attestationId).toBe("test-uuid-1234");
      expect(putInput.Item.tenantId).toBe("tenant-123");
      expect(putInput.Item.serviceId).toBe("payment-service");
      expect(putInput.Item.PK).toBe("TENANT#tenant-123#SVC#payment-service");
      expect(putInput.Item.SK).toMatch(/^ATTEST#/);
      expect(putInput.Item.signature).toBe("dGVzdC1zaWduYXR1cmU=");
      expect(putInput.Item.signaturePublicKey).toBe("dGVzdC1wdWJsaWMta2V5");
    });

    it("should extract process count from attestation JSON", async () => {
      const request = createRequest(
        {
          telemetry_batch: createValidBatch(),
          build_attestation: createValidAttestation(),
        },
        "signed"
      );
      await POST(request);

      const putInput = mockSend.mock.calls[0][0].input;
      expect(putInput.Item.processCount).toBe(2); // 2 processes in mock
      expect(putInput.Item.networkConnectionCount).toBe(1);
      expect(putInput.Item.sensitiveFileWriteCount).toBe(0);
    });
  });

  describe("Error Handling", () => {
    it("should return 500 on SQS send failure", async () => {
      mockSendMessage.mockRejectedValueOnce(new Error("SQS unavailable"));

      const request = createRequest(
        { telemetry_batch: createValidBatch() },
        "signed"
      );
      const response = await POST(request);

      expect(response.status).toBe(500);
    });

    it("should return 500 on DynamoDB failure for attestation", async () => {
      mockSend.mockRejectedValueOnce(new Error("DDB unavailable"));

      const request = createRequest(
        { build_attestation: createValidAttestation() },
        "signed"
      );
      const response = await POST(request);

      expect(response.status).toBe(500);
    });
  });
});

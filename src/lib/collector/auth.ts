/**
 * Collector request authentication.
 *
 * An agent proves it belongs to an integration by signing each request with the
 * integration's secret, the same scheme as the deployment webhook plus a timestamp:
 *
 *   X-OllinAI-Integration: {tenantId}:{integrationId}
 *   X-OllinAI-Timestamp:   unix seconds
 *   X-OllinAI-Signature:   hex HMAC-SHA256(secret, `${timestamp}.${rawBody}`)
 *
 * The tenant comes from the integration record, never from anything the caller asserts.
 * The timestamp must be within five minutes of server time, which limits how long a
 * captured request can be replayed.
 *
 * Unknown integration, wrong signature and stale timestamp all produce the same
 * response, so callers cannot probe which integrations exist.
 */

import { createHmac, timingSafeEqual } from "crypto";
import type { NextRequest } from "next/server";
import { lookupIntegration } from "@/lib/integrations/lookup";

/** Maximum accepted clock difference between agent and server, in seconds. */
export const MAX_CLOCK_SKEW_SECONDS = 300;

export type CollectorAuthResult =
  | { valid: true; tenantId: string; integrationId: string }
  | { valid: false; status: 401 | 503; error: string };

const UNAUTHORIZED: CollectorAuthResult = { valid: false, status: 401, error: "Invalid credentials" };

/** Computes the signature an agent must send. Exported for agents and tests. */
export function computeCollectorSignature(secret: string, timestamp: string, rawBody: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex");
}

function signaturesMatch(expectedHex: string, presentedHex: string): boolean {
  if (!/^[0-9a-fA-F]+$/.test(presentedHex)) return false;
  const expected = Buffer.from(expectedHex, "hex");
  const presented = Buffer.from(presentedHex, "hex");
  if (expected.length !== presented.length) return false;
  return timingSafeEqual(expected, presented);
}

/**
 * Authenticates a collector request. `rawBody` must be the exact bytes received,
 * read before any JSON parsing.
 */
export async function authenticateCollector(
  request: NextRequest,
  rawBody: string,
  nowMs: number = Date.now()
): Promise<CollectorAuthResult> {
  const integrationKey = request.headers.get("x-ollinai-integration");
  const timestamp = request.headers.get("x-ollinai-timestamp");
  const signature = request.headers.get("x-ollinai-signature");
  if (!integrationKey || !timestamp || !signature) return UNAUTHORIZED;

  if (!/^\d{1,12}$/.test(timestamp)) return UNAUTHORIZED;
  const skew = Math.abs(nowMs / 1000 - Number(timestamp));
  if (skew > MAX_CLOCK_SKEW_SECONDS) return UNAUTHORIZED;

  let integration;
  try {
    integration = await lookupIntegration(integrationKey);
  } catch (error) {
    console.error("Integration secret unavailable:", error instanceof Error ? error.name : "unknown");
    return { valid: false, status: 503, error: "Service misconfigured" };
  }
  if (!integration) return UNAUTHORIZED;

  const expected = computeCollectorSignature(integration.secretKey, timestamp, rawBody);
  if (!signaturesMatch(expected, signature)) return UNAUTHORIZED;

  return { valid: true, tenantId: integration.tenantId, integrationId: integration.integrationId };
}

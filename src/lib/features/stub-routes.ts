/**
 * Stub route feature flag.
 *
 * Some API routes return hardcoded or simulated data and have no persistence.
 * They are disabled by default (HTTP 501). They can be enabled for local
 * development only with OLLINAI_ENABLE_STUB_ROUTES, a comma-separated list of
 * route names (or "all"). The flag is ignored in production.
 */

import { NextRequest, NextResponse } from "next/server";
import { withAuthorization } from "@/lib/middleware/authorize";
import type { Permission, ResourceType } from "@/lib/types/auth";

export type StubRouteName = "rules" | "bundles" | "predictions" | "residency";

export const STUB_ROUTE_ENV = "OLLINAI_ENABLE_STUB_ROUTES";

const KNOWN_ROUTES: readonly string[] = ["rules", "bundles", "predictions", "residency"];

/** True when the flag may take effect at all (never in production). */
function isNonProduction(): boolean {
  const nodeEnv = process.env.NODE_ENV;
  const vercelEnv = process.env.VERCEL_ENV;
  // Fail closed: production, or any value we do not positively recognise as non-production.
  if (nodeEnv === "production" || vercelEnv === "production") return false;
  return true;
}

export function isStubRouteEnabled(name: StubRouteName): boolean {
  try {
    if (!isNonProduction()) return false;
    const raw = process.env[STUB_ROUTE_ENV];
    if (typeof raw !== "string" || raw.trim() === "") return false;
    const entries = raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0);
    if (entries.includes("all")) return true;
    return KNOWN_ROUTES.includes(name) && entries.includes(name);
  } catch {
    return false;
  }
}

/** Returns null when the stub route is enabled, otherwise a 501 response. */
export function stubRouteGuard(name: StubRouteName): NextResponse | null {
  if (isStubRouteEnabled(name)) return null;
  return NextResponse.json(
    {
      error: "not_implemented",
      message:
        "This route is not implemented and returns no data. It is disabled until a real backend exists.",
      route: name,
    },
    { status: 501 }
  );
}

/**
 * Guard for a stub handler: 501 when disabled, otherwise requires auth.
 * Returns a NextResponse to send back, or null to continue.
 */
export async function guardStubRoute(
  request: NextRequest,
  name: StubRouteName,
  auth: { resource: ResourceType; permission: Permission }
): Promise<NextResponse | null> {
  const disabled = stubRouteGuard(name);
  if (disabled) return disabled;
  const result = await withAuthorization(request, auth);
  if (result instanceof NextResponse) return result;
  return null;
}

/** JSON response for an enabled stub route, marked as simulated. */
export function stubJson(body: object, init?: { status?: number }): NextResponse {
  return NextResponse.json(
    { ...body, simulated: true, note: "Simulated data from a development-only stub route." },
    { status: init?.status ?? 200, headers: { "X-OllinAI-Stub": "true" } }
  );
}

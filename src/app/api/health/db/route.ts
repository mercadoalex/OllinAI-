import { NextResponse } from "next/server";

/**
 * Public liveness probe.
 *
 * This route is reachable without authentication, so it reveals nothing about the
 * deployment and does not touch the database. (An earlier version returned the tenant
 * id, AWS region, an access key prefix, and ran a DynamoDB query for every caller.)
 */
export async function GET() {
  return NextResponse.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
}

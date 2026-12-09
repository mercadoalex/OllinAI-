import { describe, it, expect, afterEach } from "vitest";
import { vi } from "vitest";
import { isStubRouteEnabled, stubRouteGuard } from "@/lib/features/stub-routes";

function env(flag: string | undefined, nodeEnv = "development", vercel = "") {
  vi.stubEnv("NODE_ENV", nodeEnv);
  vi.stubEnv("VERCEL_ENV", vercel);
  vi.stubEnv("OLLINAI_ENABLE_STUB_ROUTES", flag as string);
}

afterEach(() => vi.unstubAllEnvs());

describe("stub route flag", () => {
  it("is off when unset or empty", () => {
    env(undefined);
    delete process.env.OLLINAI_ENABLE_STUB_ROUTES;
    expect(isStubRouteEnabled("rules")).toBe(false);
    env("");
    expect(isStubRouteEnabled("rules")).toBe(false);
    env("  , ,");
    expect(isStubRouteEnabled("rules")).toBe(false);
  });

  it("parses a comma-separated list", () => {
    env("rules,residency");
    expect(isStubRouteEnabled("rules")).toBe(true);
    expect(isStubRouteEnabled("residency")).toBe(true);
    expect(isStubRouteEnabled("bundles")).toBe(false);
    expect(isStubRouteEnabled("predictions")).toBe(false);
  });

  it("enables everything with all", () => {
    env("all");
    for (const n of ["rules", "bundles", "predictions", "residency"] as const) {
      expect(isStubRouteEnabled(n)).toBe(true);
    }
  });

  it("ignores unknown names and does not match substrings", () => {
    env("foo,rule,rules2,true,1");
    expect(isStubRouteEnabled("rules")).toBe(false);
    expect(isStubRouteEnabled("bundles")).toBe(false);
  });

  it("tolerates whitespace and case", () => {
    env("  Rules , BUNDLES ");
    expect(isStubRouteEnabled("rules")).toBe(true);
    expect(isStubRouteEnabled("bundles")).toBe(true);
    env(" ALL ");
    expect(isStubRouteEnabled("predictions")).toBe(true);
  });

  it("never enables in production, whichever variable says so", () => {
    env("all", "production");
    expect(isStubRouteEnabled("rules")).toBe(false);
    env("all", "development", "production");
    expect(isStubRouteEnabled("rules")).toBe(false);
    env("rules", "production", "production");
    expect(isStubRouteEnabled("rules")).toBe(false);
  });

  it("allows preview and test environments", () => {
    env("rules", "test", "preview");
    expect(isStubRouteEnabled("rules")).toBe(true);
  });

  it("guard returns null when enabled and a 501 body otherwise", async () => {
    env("rules");
    expect(stubRouteGuard("rules")).toBeNull();
    const res = stubRouteGuard("bundles");
    expect(res?.status).toBe(501);
    const body = await res!.json();
    expect(body.error).toBe("not_implemented");
    expect(body.route).toBe("bundles");
    expect(body.message).toMatch(/not implemented/);
  });
});

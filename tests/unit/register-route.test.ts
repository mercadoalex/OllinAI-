import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { mockCreateUser, mockEmailExists, mockSeed } = vi.hoisted(() => ({
  mockCreateUser: vi.fn(),
  mockEmailExists: vi.fn(),
  mockSeed: vi.fn(),
}));
vi.mock("@/lib/auth/users", () => ({ createUser: mockCreateUser, emailExists: mockEmailExists }));
vi.mock("@/lib/demo/seed-tenant", () => ({ seedTenantDemoData: mockSeed }));

import { POST } from "@/app/api/auth/register/route";

const base = { email: "new@example.com", name: "New User", password: "Str0ng!Passw0rd#" };
const post = (body: unknown) =>
  POST(
    new NextRequest("http://localhost/api/auth/register", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    })
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockEmailExists.mockResolvedValue(false);
  mockSeed.mockResolvedValue(undefined);
  mockCreateUser.mockResolvedValue({ userId: "u1", tenantId: "new-tenant", role: "tenant_admin" });
});

describe("POST /api/auth/register", () => {
  it("refuses to join an existing tenant by id", async () => {
    const res = await post({ ...base, tenantId: "3f2b8c1e-8c52-4b8e-9a43-0d3c1f6c9d11" });
    expect(res.status).toBe(403);
    expect(mockCreateUser).not.toHaveBeenCalled();
    expect(mockEmailExists).not.toHaveBeenCalled();
  });

  it("refuses a tenantId of any type", async () => {
    for (const tenantId of ["not-a-uuid", 123, null as unknown as string, {}]) {
      const res = await post({ ...base, tenantId });
      expect([400, 403]).toContain(res.status);
      expect(mockCreateUser).not.toHaveBeenCalled();
    }
  });

  it("creates a new tenant and never passes a tenantId to createUser", async () => {
    const res = await post({ ...base, tenantName: "Acme" });
    expect(res.status).toBe(201);
    expect(mockCreateUser).toHaveBeenCalledTimes(1);
    expect(mockCreateUser.mock.calls[0][0]).not.toHaveProperty("tenantId");
    expect((await res.json()).role).toBe("tenant_admin");
    expect(mockSeed).toHaveBeenCalledWith("new-tenant");
  });
});

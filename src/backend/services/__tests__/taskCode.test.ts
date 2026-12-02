import { beforeEach, describe, expect, it, vi } from "vitest";

// Stands in for the atomic `INSERT … ON CONFLICT DO UPDATE … RETURNING current_seq` counter of document_sequences.
const counters = new Map<string, number>();
vi.mock("@/backend/db/db", () => ({
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("INSERT INTO document_sequences")) {
      const key = String(params.length === 1 ? `TSK:${params[0]}` : `${params[0]}:${params[1]}`);
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      return { rows: [{ current_seq: next }] };
    }
    return { rows: [] };
  }),
}));
vi.mock("@/backend/services/dates", () => ({ todayVN: () => "2026-12-02" }));

import { generateTaskCode, isUniqueViolation } from "../codeGenerator";

beforeEach(() => counters.clear());

describe("generateTaskCode — mã công việc không trùng", () => {
  it("gives TSK-YYMM-NNNN from the monthly counter", async () => {
    expect(await generateTaskCode()).toBe("TSK-2612-0001");
    expect(await generateTaskCode()).toBe("TSK-2612-0002");
  });

  it("never hands out the same code to many people creating tasks at the same moment", async () => {
    const codes = await Promise.all(Array.from({ length: 200 }, () => generateTaskCode()));
    expect(new Set(codes).size).toBe(200);
  });

  it("skips a code that is already used (e.g. typed by hand)", async () => {
    const used = new Set(["TSK-2612-0001", "TSK-2612-0002"]);
    expect(await generateTaskCode(async (c) => used.has(c))).toBe("TSK-2612-0003");
  });
});

describe("isUniqueViolation", () => {
  it("recognises the Postgres unique-violation error only", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
    expect(isUniqueViolation({ code: "23503" })).toBe(false);
    expect(isUniqueViolation(new Error("x"))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });
});

import { describe, expect, it, vi } from "vitest";

/**
 * Mở cổng khi trình duyệt còn bản đệm cũ: màn hình ghi bản cũ vào localStorage trước khi tải xong bản máy chủ.
 * Bản cũ đó không được gửi ngược lên máy chủ (từng làm nhóm đã xóa hiện lại, nhóm mới tạo bị mất).
 */
const OLD = [{ id: "BAN ISO" }, { id: "KTCN" }];
const NEW = [{ id: "BAN ISO" }, { id: "KẾ TOÁN" }];

async function openPortalWithStaleCopy(key: string) {
  vi.resetModules();
  class FakeStorage {
    m = new Map<string, string>();
    get length() { return this.m.size; }
    key(i: number) { return [...this.m.keys()][i] ?? null; }
    getItem(k: string) { return this.m.get(k) ?? null; }
    setItem(k: string, v: string) { this.m.set(k, v); }
    removeItem(k: string) { this.m.delete(k); }
  }
  const posts: any[] = [];
  const win: any = new EventTarget();
  win.localStorage = new FakeStorage();
  win.sessionStorage = new FakeStorage();
  win.location = { origin: "http://localhost" };
  win.fetch = async (_input: any, init?: any) => {
    if (init?.method === "POST") {
      posts.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ success: true, version: 11 }));
    }
    return new Response(JSON.stringify({ data: { [key]: NEW }, versions: { [key]: 10 } }));
  };
  vi.stubGlobal("window", win);
  vi.stubGlobal("fetch", (...a: any[]) => win.fetch(...a));
  win.localStorage.setItem(`tbr_srv_migrated_v1_${key}`, "1");
  const { hydrateServerBackedKeys } = await import("../storageSync");
  win.localStorage.setItem(key, JSON.stringify(OLD));
  await hydrateServerBackedKeys();
  await new Promise((r) => setTimeout(r, 600));
  vi.unstubAllGlobals();
  return posts;
}

describe("bản đệm cũ không ghi ngược lên máy chủ", () => {
  for (const key of ["unified_functional_groups", "unified_company_resources"]) {
    it(key, async () => {
      expect(await openPortalWithStaleCopy(key)).toEqual([]);
    });
  }
});

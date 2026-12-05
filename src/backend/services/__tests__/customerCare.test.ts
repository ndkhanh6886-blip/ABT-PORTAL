import { beforeEach, describe, expect, it, vi } from "vitest";

type Call = { sql: string; params: any[] };
const calls: Call[] = [];

vi.mock("@/backend/db/db", () => ({
  query: vi.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    if (sql.includes("INSERT INTO customer_incidents")) return { rows: [{ id: 1, incident_code: params[0], lot_number: params[8] }] };
    if (sql.includes("INSERT INTO tech_care_logs")) return { rows: [{ id: 7, activity_date: params[4] }] };
    if (sql.includes("UPDATE tech_care_logs SET customer_id")) return { rows: [] };
    return { rows: [] };
  }),
  logAudit: vi.fn(async () => {}),
}));

import { hasPermission } from "@/backend/services/permissions";
import { incidentSourceOf, listIncidents, reportIncident, saveCare } from "@/backend/services/customerCare";

const sale = { username: "sale1", full_name: "Nguyễn Sale", role: "sales", department: "Kinh Doanh", permissions: {} };
const app = { username: "app1", full_name: "Trần App", role: "application", department: "Application", permissions: {} };
const accountant = { username: "kt1", full_name: "Lê Kế Toán", role: "staff", department: "Kế Toán", permissions: {} };

beforeEach(() => {
  calls.length = 0;
});

describe("quyền khu Chăm sóc KH & Sự cố", () => {
  it("mặc định: sale ghi chăm sóc KH và báo sự cố, APP ghi chăm sóc kỹ thuật và xử lý sự cố", () => {
    expect(hasPermission(sale, "care.view")).toBe(true);
    expect(hasPermission(sale, "care.sales.manage")).toBe(true);
    expect(hasPermission(sale, "care.incident.report")).toBe(true);
    expect(hasPermission(sale, "care.tech.manage")).toBe(false);
    expect(hasPermission(sale, "care.incident.handle")).toBe(false);

    expect(hasPermission(app, "care.view")).toBe(true);
    expect(hasPermission(app, "care.tech.manage")).toBe(true);
    expect(hasPermission(app, "care.incident.handle")).toBe(true);

    expect(hasPermission(accountant, "care.view")).toBe(false);
    expect(hasPermission(accountant, "care.incident.report")).toBe(false);
  });

  it("Quản trị tick riêng thì theo tick (cấp cho phòng khác, hoặc tắt với sale)", () => {
    const kt = { ...accountant, permissions: { "care.view": true, "care.incident.report": true } };
    expect(hasPermission(kt, "care.view")).toBe(true);
    expect(hasPermission(kt, "care.incident.report")).toBe(true);
    expect(hasPermission(kt, "care.sales.manage")).toBe(false);
    const viewOnlySale = { ...sale, permissions: { "care.sales.manage": false } };
    expect(hasPermission(viewOnlySale, "care.view")).toBe(true);
    expect(hasPermission(viewOnlySale, "care.sales.manage")).toBe(false);
  });
});

describe("nhật ký chăm sóc", () => {
  it("sale ghi nhật ký chăm sóc KH với care_kind SALES; không ghi được nhật ký kỹ thuật", async () => {
    await saveCare(sale, "SALES", { customer_name: "BV Chợ Rẫy", activity_type: "Thăm khách hàng", content: "Thăm khoa XN", activity_date: "2026-12-04" });
    const ins = calls.find((c) => c.sql.includes("INSERT INTO tech_care_logs"))!;
    expect(ins.params.at(-1)).toBe("SALES");
    expect(ins.params[7]).toBe("Nguyễn Sale"); // người thực hiện mặc định là người ghi
    await expect(saveCare(sale, "TECH", { customer_name: "X", activity_type: "Khác", content: "y" })).rejects.toMatchObject({ status: 403 });
  });

  it("chặn hẹn chăm sóc tiếp trước ngày thực hiện và sửa nhật ký khác loại", async () => {
    await expect(
      saveCare(sale, "SALES", { customer_name: "X", activity_type: "Khác", content: "y", activity_date: "2026-12-04", next_followup_date: "2026-12-01" })
    ).rejects.toThrow(/sau ngày thực hiện/);
    await expect(saveCare(sale, "SALES", { id: 5, customer_name: "X", activity_type: "Khác", content: "y" })).rejects.toMatchObject({ status: 404 });
    const upd = calls.find((c) => c.sql.includes("UPDATE tech_care_logs SET customer_id"))!;
    expect(upd.sql).toContain("care_kind=$13");
    expect(upd.params.at(-1)).toBe("SALES");
  });
});

describe("khiếu nại & sự cố", () => {
  it("sale báo sự cố: ghi nguồn Kinh doanh, người báo, mã INC; phân loại / mức độ lạ về mặc định", async () => {
    const row = await reportIncident(sale, {
      customer_name: "BV Chợ Rẫy",
      description: "Kit cho kết quả dương tính giả",
      lot_number: "L2611",
      incident_category: "HACK",
      severity: "???",
    });
    expect(row.incident_code).toMatch(/^INC-\d{4}-[A-Z0-9]{8}$/);
    const ins = calls.find((c) => c.sql.includes("INSERT INTO customer_incidents"))!;
    expect(ins.params[9]).toBe("OTHER");
    expect(ins.params[11]).toBe("MEDIUM");
    expect(ins.params.slice(15, 18)).toEqual(["SALES", "Nguyễn Sale", "Kinh Doanh"]);
    // hạn đóng hồ sơ theo mức độ (Trung bình: 45 ngày) và bước đầu tiên của lịch sử hồ sơ
    expect(ins.params[18]).toBe(45);
    expect(JSON.parse(ins.params[19])[0].action).toBe("Tiếp nhận khiếu nại");
  });

  it("thiếu khách hàng / mô tả hoặc không có quyền thì từ chối", async () => {
    await expect(reportIncident(sale, { customer_name: "X", description: " " })).rejects.toMatchObject({ status: 400 });
    await expect(reportIncident(accountant, { customer_name: "X", description: "y" })).rejects.toMatchObject({ status: 403 });
  });

  it("nguồn báo theo phòng; lọc đang xử lý theo bước", async () => {
    expect(incidentSourceOf(app)).toBe("APP");
    expect(incidentSourceOf(sale)).toBe("SALES");
    await listIncidents({ state: "open", customer: "", reporter: "Nguyễn Sale" });
    const q = calls.at(-1)!;
    expect(q.params).toEqual(["open", "", "Nguyễn Sale"]);
    expect(q.sql).toContain("<> 'Completed'");
  });
});

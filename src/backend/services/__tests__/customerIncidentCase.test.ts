import { beforeEach, describe, expect, it, vi } from "vitest";

type Call = { sql: string; params: any[] };
const calls: Call[] = [];
let row: any = null;

const fakeClient = {
  query: vi.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    if (sql.startsWith("SELECT * FROM customer_incidents")) return { rows: row ? [row] : [] };
    if (sql.startsWith("UPDATE customer_incidents SET")) {
      // áp các cột $n vào bản ghi giả để kiểm tra kết quả
      const assigns = sql.slice(sql.indexOf("SET") + 3, sql.indexOf("WHERE")).split(",").map((x) => x.trim());
      const next = { ...row };
      for (const a of assigns) {
        const [col, expr] = a.split("=").map((x) => x.trim());
        const m = /^\$(\d+)/.exec(expr);
        if (m) {
          const v = params[Number(m[1]) - 1];
          next[col] = expr.includes("::jsonb") ? JSON.parse(v) : v;
        } else if (expr === "NOW()") next[col] = "now";
      }
      row = next;
      return { rows: [row] };
    }
    if (sql.startsWith("SELECT 1 FROM rma_returns")) return { rows: params[0] === "RMA-1" ? [{}] : [] };
    return { rows: [] };
  }),
};

vi.mock("@/backend/db/db", () => ({
  query: vi.fn(async () => ({ rows: [] })),
  logAudit: vi.fn(async () => {}),
  withTransaction: vi.fn(async (cb: any) => cb(fakeClient)),
}));

import { advanceIncident } from "@/backend/services/customerCare";
import { caseStageOf, caseDeadline, legacyStepFor } from "@/shared/customerCare";

const sale = { username: "sale1", full_name: "Nguyễn Sale", role: "sales", department: "Kinh Doanh", permissions: {} };
const app = { username: "app1", full_name: "Trần App", role: "application", department: "Application", permissions: {} };

const fresh = () => ({
  id: 5,
  incident_code: "INC-2026-ABC",
  customer_name: "BV A",
  severity: "HIGH",
  current_step: "Step1",
  resolution_status: "Investigating",
  verification: {},
  containment: {},
  capa_track: {},
  case_links: {},
  case_history: [],
  created_at: "2026-12-01T03:00:00.000Z",
});

beforeEach(() => {
  calls.length = 0;
  row = fresh();
});

describe("giai đoạn hồ sơ (suy ra, kể cả phiếu cũ)", () => {
  it("phiếu cũ của màn 6 bước vẫn hiện đúng giai đoạn", () => {
    expect(caseStageOf({ current_step: "Step1" })).toBe("RECEIVED");
    expect(caseStageOf({ current_step: "Step2" })).toBe("VERIFYING");
    expect(caseStageOf({ current_step: "Step4", root_cause_conclusion: "x" })).toBe("IN_PROGRESS");
    expect(caseStageOf({ current_step: "Completed", resolution_status: "Resolved" })).toBe("CLOSED");
    expect(caseStageOf({ current_step: "Completed", resolution_status: "Not an issue" })).toBe("CLOSED_INVALID");
    expect(legacyStepFor({ current_step: "Step5", verification: { is_valid: true } })).toBe("Step5");
  });

  it("hạn xác minh theo mức độ, hạn đóng theo due_date", () => {
    expect(caseDeadline({ current_step: "Step1", severity: "CRITICAL", created_at: "2026-12-01T03:00:00.000Z" })).toEqual({ kind: "verify", date: "2026-12-02" });
    expect(caseDeadline({ current_step: "Step3", verification: { is_valid: true }, due_date: "2026-12-31" })).toEqual({ kind: "close", date: "2026-12-31" });
    expect(caseDeadline({ current_step: "Completed" })).toBeNull();
  });
});

describe("quy trình liên tục", () => {
  it("không phải sự cố: cần kết luận + phản hồi khách, rồi đóng phiếu", async () => {
    await expect(advanceIncident(app, 5, "verify", { is_valid: false, conclusion: "Khách dùng sai nhiệt độ" })).rejects.toThrow(/phản hồi/);
    const r = await advanceIncident(app, 5, "verify", { is_valid: false, conclusion: "Khách dùng sai nhiệt độ", customer_reply: "Hướng dẫn lại" });
    expect(r.current_step).toBe("Completed");
    expect(r.resolution_status).toBe("Not an issue");
    expect(r.not_real_issue_reason).toBe("Khách dùng sai nhiệt độ");
    expect(caseStageOf(r)).toBe("CLOSED_INVALID");
  });

  it("sale không được xác minh / làm CAPA nhưng được ghi biện pháp cho khách", async () => {
    await expect(advanceIncident(sale, 5, "verify", { is_valid: true, conclusion: "x" })).rejects.toThrow(/Application/);
    await advanceIncident(app, 5, "verify", { is_valid: true, conclusion: "Lô lỗi thật" });
    await expect(advanceIncident(sale, 5, "capa_save", { capa: { root_cause: "x" } })).rejects.toThrow(/Application/);
    const r = await advanceIncident(sale, 5, "containment_add", { type: "REPLACE", note: "Gửi 2 kit thay thế" });
    expect(r.containment.actions).toHaveLength(1);
  });

  it("là sự cố: 2 nhánh song song, chỉ đóng khi khách hài lòng VÀ CAPA hiệu lực", async () => {
    await expect(advanceIncident(app, 5, "containment_add", { type: "REPLACE", note: "x" })).rejects.toThrow(/xác minh/);
    let r = await advanceIncident(app, 5, "verify", { is_valid: true, conclusion: "Tái hiện được lỗi trên mẫu lưu" });
    expect(r.current_step).toBe("Step3");
    expect(r.due_date).toBeTruthy();
    expect(caseStageOf(r)).toBe("IN_PROGRESS");

    await advanceIncident(app, 5, "containment_add", { type: "REPLACE", note: "Đổi kit" });
    r = await advanceIncident(sale, 5, "containment_confirm", { satisfied: true, note: "BS A xác nhận qua điện thoại" });
    await expect(advanceIncident(app, 5, "close", {})).rejects.toThrow(/CAPA/);

    await expect(advanceIncident(app, 5, "capa_verify", { effective: true, result: "ok" })).rejects.toThrow(/nguyên nhân/);
    r = await advanceIncident(app, 5, "capa_save", { capa: { root_cause: "Nhiệt độ ủ lệch", corrective: "Hiệu chuẩn tủ ủ", five_why: ["a", "b"] } });
    expect(r.root_cause_conclusion).toBe("Nhiệt độ ủ lệch");
    expect(r.corrective_actions).toBe("Hiệu chuẩn tủ ủ");
    expect(r.current_step).toBe("Step6");
    r = await advanceIncident(app, 5, "capa_verify", { effective: true, result: "3 lô tiếp theo đạt" });
    expect(caseStageOf(r)).toBe("READY_TO_CLOSE");

    r = await advanceIncident(app, 5, "close", {});
    expect(r.current_step).toBe("Completed");
    expect(r.resolution_status).toBe("Resolved");
    expect(r.closed_at).toBe("now");
    expect(caseStageOf(r)).toBe("CLOSED");
    expect(r.case_history.map((h: any) => h.action)).toContain("Đóng hồ sơ sự cố");
    await expect(advanceIncident(app, 5, "containment_add", { type: "REPLACE", note: "x" })).rejects.toThrow(/đã đóng/);
  });

  it("sửa CAPA sau khi đã kiểm tra hiệu lực → phải kiểm tra lại", async () => {
    await advanceIncident(app, 5, "verify", { is_valid: true, conclusion: "ok" });
    await advanceIncident(app, 5, "capa_save", { capa: { root_cause: "A", preventive: "P" } });
    let r = await advanceIncident(app, 5, "capa_verify", { effective: true, result: "ok" });
    expect(r.capa_track.effective).toBe(true);
    r = await advanceIncident(app, 5, "capa_save", { capa: { root_cause: "B" } });
    expect(r.capa_track.effective).toBeNull();
  });

  it("liên kết RMA chỉ khi phiếu tồn tại", async () => {
    await expect(advanceIncident(sale, 5, "link", { kind: "rma", code: "RMA-X" })).rejects.toThrow(/Không tìm thấy/);
    const r = await advanceIncident(sale, 5, "link", { kind: "rma", code: "RMA-1" });
    expect(r.case_links.rma).toEqual(["RMA-1"]);
  });
});

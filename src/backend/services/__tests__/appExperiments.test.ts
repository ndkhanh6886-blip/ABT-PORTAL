import { describe, expect, it } from "vitest";
import {
  ExpRuleError,
  allowedActions,
  assertEditable,
  computeStats,
  experimentCode,
  parsePastedResults,
  parseQualitative,
  planTransition,
  sanitizeAttachments,
  sanitizeHeaderPatch,
  sanitizeItems,
  sanitizeRun,
  sanitizeSamples,
  transitionPatch,
  wilson,
  type ExpActor,
  type ExpSnapshot,
} from "../appExperiments";

const staff: ExpActor = { name: "Trần Tài", username: "abt010", canEdit: true, canApprove: false, isAdmin: false };
const head: ExpActor = { name: "Nguyễn Văn Hiếu", username: "abt002", canEdit: true, canApprove: true, isAdmin: false };
const viewer: ExpActor = { name: "Người Xem", username: "abt099", canEdit: false, canApprove: false, isAdmin: false };

const draft = (extra: Partial<ExpSnapshot> = {}): ExpSnapshot => ({
  status: "DRAFT",
  title: "Đánh giá kit HBV trên 100 mẫu",
  objective: "Xác định độ nhạy, độ đặc hiệu",
  method: "Tách chiết + realtime PCR",
  acceptance_criteria: "Độ nhạy ≥ 95%",
  created_by: "Trần Tài",
  created_by_username: "abt010",
  sampleCount: 0,
  validRunsWithResults: 0,
  ...extra,
});

const rule = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ExpRuleError);
    return e as ExpRuleError;
  }
  throw new Error("không ném lỗi");
};

describe("appExperiments — quy trình duyệt 2 bước", () => {
  it("đi hết luồng Nháp → Chờ duyệt đề cương → Đang thực hiện → Chờ duyệt báo cáo → Hoàn thành", () => {
    expect(planTransition(draft(), "submit_protocol", staff)).toBe("PROTOCOL_REVIEW");
    expect(planTransition(draft({ status: "PROTOCOL_REVIEW", protocol_submitted_by: "Trần Tài" }), "approve_protocol", head)).toBe("IN_PROGRESS");
    const running = draft({ status: "IN_PROGRESS", validRunsWithResults: 2, conclusion: "Đạt tiêu chí", verdict: "PASS" });
    expect(planTransition(running, "submit_report", staff)).toBe("REPORT_REVIEW");
    expect(planTransition({ ...running, status: "REPORT_REVIEW", report_submitted_by: "Trần Tài" }, "approve_report", head)).toBe("COMPLETED");
  });

  it("đề cương thiếu phương pháp / tiêu chí chấp nhận thì không gửi duyệt được", () => {
    const e = rule(() => planTransition(draft({ method: "", acceptance_criteria: " " }), "submit_protocol", staff));
    expect(e.status).toBe(400);
    expect(e.message).toContain("phương pháp");
    expect(e.message).toContain("tiêu chí chấp nhận");
  });

  it("báo cáo cần lần chạy hợp lệ có kết quả, kết luận và kết quả đánh giá", () => {
    const base = draft({ status: "IN_PROGRESS" });
    expect(rule(() => planTransition(base, "submit_report", staff)).message).toContain("lần chạy hợp lệ");
    expect(rule(() => planTransition({ ...base, validRunsWithResults: 1 }, "submit_report", staff)).message).toContain("kết luận");
    expect(rule(() => planTransition({ ...base, validRunsWithResults: 1, conclusion: "x" }, "submit_report", staff)).message).toContain("Đạt / Không đạt");
  });

  it("chỉ người có quyền duyệt được duyệt, và không tự duyệt hồ sơ mình lập", () => {
    const review = draft({ status: "PROTOCOL_REVIEW", protocol_submitted_by: "Trần Tài" });
    expect(rule(() => planTransition(review, "approve_protocol", staff)).status).toBe(403);
    const own = draft({ status: "PROTOCOL_REVIEW", created_by: "Nguyễn Văn Hiếu", created_by_username: "abt002", protocol_submitted_by: "Nguyễn Văn Hiếu" });
    expect(rule(() => planTransition(own, "approve_protocol", head)).message).toContain("khác người lập");
    expect(rule(() => planTransition(draft(), "submit_protocol", viewer)).status).toBe(403);
  });

  it("trả lại, thu hồi, hủy, mở lại bắt buộc lý do và về đúng trạng thái", () => {
    const review = draft({ status: "PROTOCOL_REVIEW" });
    expect(rule(() => planTransition(review, "return_protocol", head)).status).toBe(400);
    expect(planTransition(review, "return_protocol", head, "Bổ sung cỡ mẫu")).toBe("DRAFT");
    expect(planTransition(review, "withdraw", staff, "Sửa lại")).toBe("DRAFT");
    expect(planTransition(draft({ status: "REPORT_REVIEW" }), "withdraw", staff, "Sửa lại")).toBe("IN_PROGRESS");
    expect(planTransition(draft({ status: "REPORT_REVIEW" }), "return_report", head, "Thiếu ảnh")).toBe("IN_PROGRESS");
    expect(planTransition(draft({ status: "IN_PROGRESS" }), "cancel", staff, "Khách hủy")).toBe("CANCELLED");
    expect(planTransition(draft({ status: "COMPLETED" }), "reopen", head, "Bổ sung lần chạy")).toBe("IN_PROGRESS");
    expect(rule(() => planTransition(draft({ status: "COMPLETED" }), "cancel", staff, "x")).status).toBe(409);
  });

  it("nút hiện theo trạng thái và quyền", () => {
    expect(allowedActions("DRAFT", staff)).toEqual(["submit_protocol", "cancel"]);
    expect(allowedActions("PROTOCOL_REVIEW", staff)).toEqual(["withdraw", "cancel"]);
    expect(allowedActions("PROTOCOL_REVIEW", head)).toEqual(["approve_protocol", "return_protocol", "withdraw", "cancel"]);
    expect(allowedActions("COMPLETED", staff)).toEqual([]);
    expect(allowedActions("COMPLETED", head)).toEqual(["reopen"]);
    expect(allowedActions("IN_PROGRESS", viewer)).toEqual([]);
  });

  it("ghi người duyệt / người gửi kèm khi chuyển trạng thái", () => {
    const now = new Date("2026-12-04T03:00:00Z");
    expect(transitionPatch("approve_report", "Nguyễn Văn Hiếu", null, now)).toEqual({ report_approved_by: "Nguyễn Văn Hiếu", report_approved_at: now, finished_at: now });
    expect(transitionPatch("return_protocol", "X", "Thiếu", now)).toMatchObject({ return_reason: "Thiếu", protocol_submitted_by: null });
    expect(transitionPatch("reopen", "X", "Bổ sung", now)).toMatchObject({ report_approved_by: null, finished_at: null });
  });
});

describe("appExperiments — sửa theo trạng thái", () => {
  it("đề cương khóa sau khi duyệt; kết luận chỉ nhập khi đang thực hiện", () => {
    expect(() => assertEditable("DRAFT", { method: "x", owner_name: "y" })).not.toThrow();
    expect(rule(() => assertEditable("IN_PROGRESS", { method: "x" })).message).toContain("Đề cương đã được duyệt");
    expect(() => assertEditable("IN_PROGRESS", { conclusion: "x", verdict: "PASS", members: [] })).not.toThrow();
    expect(rule(() => assertEditable("DRAFT", { conclusion: "x" })).status).toBe(409);
    expect(rule(() => assertEditable("COMPLETED", { owner_name: "x" })).status).toBe(409);
  });
});

describe("appExperiments — chuẩn hóa dữ liệu", () => {
  it("hồ sơ: loại hợp lệ, thành viên tách dấu phẩy, ngày kết thúc sau ngày bắt đầu", () => {
    const p = sanitizeHeaderPatch({ exp_type: "SITE_VERIFICATION", members: "An, Bình; An\nChi", planned_start: "2026-12-01", planned_end: "2026-12-10", customer_id: "7" });
    expect(p).toMatchObject({ exp_type: "SITE_VERIFICATION", members: ["An", "Bình", "Chi"], customer_id: 7 });
    expect(rule(() => sanitizeHeaderPatch({ exp_type: "ABC" })).status).toBe(400);
    expect(rule(() => sanitizeHeaderPatch({ planned_start: "2026-12-10", planned_end: "2026-12-01" })).message).toContain("sau ngày bắt đầu");
    expect(rule(() => sanitizeHeaderPatch({ verdict: "OK" })).status).toBe(400);
    expect(sanitizeHeaderPatch({ title: "  Tên  " })).toEqual({ title: "Tên" });
  });

  it("đính kèm chỉ nhận file đã tải lên hệ thống", () => {
    expect(sanitizeAttachments([{ name: "a.pdf", url: "/api/upload?file=x.pdf", size: 10 }, { name: "b", url: "https://evil/x" }, null])).toEqual([
      { name: "a.pdf", url: "/api/upload?file=x.pdf", size: 10 },
    ]);
  });

  it("mẫu: bỏ dòng trống, báo trùng mã, đọc kết quả tham chiếu tiếng Việt", () => {
    const s = sanitizeSamples([
      { sample_code: "S01", ref_result: "Dương tính", ref_value: "2,5" },
      { sample_code: "" },
      { sample_code: "S02", ref_result: "âm" },
    ]);
    expect(s.map((x) => [x.sample_code, x.ref_result, x.ref_value])).toEqual([
      ["S01", "POS", 2.5],
      ["S02", "NEG", null],
    ]);
    expect(rule(() => sanitizeSamples([{ sample_code: "S1" }, { sample_code: "s1" }])).message).toContain("trùng");
  });

  it("kit / thiết bị: loại phải hợp lệ", () => {
    expect(sanitizeItems([{ kind: "KIT_LOT", name: "Kit HBV", lot_or_serial: "L01" }, { kind: "EQUIPMENT", name: "" }])).toHaveLength(1);
    expect(rule(() => sanitizeItems([{ kind: "X", name: "Máy" }])).status).toBe(400);
  });

  it("lần chạy: mẫu phải có trong danh sách, kết quả đọc được, không hợp lệ thì cần lý do", () => {
    const run = sanitizeRun({ results: [{ sample_code: "s01", value: "28.4", result: "+" }, { sample_code: "", value: "" }] }, ["S01"]);
    expect(run.results).toEqual([{ sample_code: "S01", value: 28.4, result: "POS", note: "" }]);
    expect(run.is_valid).toBe(true);
    expect(rule(() => sanitizeRun({ results: [{ sample_code: "S09", result: "+" }] }, ["S01"])).message).toContain("S09");
    expect(rule(() => sanitizeRun({ results: [{ sample_code: "S01", result: "maybe" }] }, ["S01"])).message).toContain("không đọc được");
    expect(rule(() => sanitizeRun({ is_valid: false }, [])).message).toContain("lý do");
  });

  it("đọc kết quả định tính nhiều cách viết", () => {
    expect(["Dương", "POS", "+", "Detected", "phát hiện"].map(parseQualitative)).toEqual(["POS", "POS", "POS", "POS", "POS"]);
    expect(["Âm", "neg", "-", "Not detected", "Âm tính"].map(parseQualitative)).toEqual(["NEG", "NEG", "NEG", "NEG", "NEG"]);
    expect(parseQualitative("Không hợp lệ")).toBe("INVALID");
    expect(parseQualitative("???")).toBe("");
  });

  it("dán bảng kết quả từ Excel (bỏ dòng tiêu đề)", () => {
    const rows = parsePastedResults("Mã mẫu\tCt\tKết quả\nS01\t28,1\tDương\nS02\t\tÂm\tmờ\n");
    expect(rows).toEqual([
      { sample_code: "S01", value: 28.1, result: "POS", note: "" },
      { sample_code: "S02", value: null, result: "NEG", note: "mờ" },
    ]);
  });

  it("mã hồ sơ", () => {
    expect(experimentCode("2612", 7)).toBe("APP-EXP2612-007");
  });
});

describe("appExperiments — thống kê", () => {
  const samples = [
    { sample_code: "P1", ref_result: "POS" },
    { sample_code: "P2", ref_result: "POS" },
    { sample_code: "P3", ref_result: "POS" },
    { sample_code: "P4", ref_result: "POS" },
    { sample_code: "N1", ref_result: "NEG" },
    { sample_code: "N2", ref_result: "NEG" },
    { sample_code: "N3", ref_result: "NEG" },
    { sample_code: "X1", ref_result: null },
  ];

  it("bảng 2x2, độ nhạy / đặc hiệu / độ phù hợp / Kappa; bỏ qua lần chạy không hợp lệ", () => {
    const runs = [
      {
        is_valid: true,
        results: [
          { sample_code: "P1", result: "POS" },
          { sample_code: "P2", result: "POS" },
          { sample_code: "P3", result: "POS" },
          { sample_code: "P4", result: "NEG" },
          { sample_code: "N1", result: "NEG" },
          { sample_code: "N2", result: "NEG" },
          { sample_code: "N3", result: "POS" },
          { sample_code: "X1", result: "POS" },
          { sample_code: "P1", result: "INVALID" },
        ],
      },
      { is_valid: false, results: [{ sample_code: "P4", result: "NEG" }] },
    ];
    const s = computeStats(samples, runs);
    const c = s.concordance!;
    expect([c.tp, c.fp, c.fn, c.tn, c.invalid, c.noReference]).toEqual([3, 1, 1, 2, 1, 1]);
    expect(c.sensitivity.value).toBeCloseTo(0.75);
    expect(c.specificity.value).toBeCloseTo(2 / 3);
    expect(c.agreement.value).toBeCloseTo(5 / 7);
    // po = 5/7, pe = (4*4 + 3*3)/49 = 25/49 → kappa = (35/49 - 25/49) / (24/49) = 10/24
    expect(c.kappa).toBeCloseTo(10 / 24);
    expect(s.validRuns).toBe(1);
    expect(s.totalRuns).toBe(2);
  });

  it("độ lặp lại: TB, SD (n-1), CV% theo mẫu, gộp các lần chạy hợp lệ", () => {
    const runs = [
      { is_valid: true, results: [{ sample_code: "P1", value: 28 }, { sample_code: "P1", value: 30 }, { sample_code: "P2", value: 31 }] },
      { is_valid: true, results: [{ sample_code: "p1", value: 29 }] },
      { is_valid: false, results: [{ sample_code: "P2", value: 40 }] },
    ];
    const s = computeStats(samples, runs);
    expect(s.concordance).toBeNull();
    expect(s.repeatability).toHaveLength(1);
    const r = s.repeatability[0];
    expect(r).toMatchObject({ sample_code: "P1", n: 3, mean: 29, min: 28, max: 30 });
    expect(r.sd).toBeCloseTo(1);
    expect(r.cv).toBeCloseTo((1 / 29) * 100);
  });

  it("khoảng tin cậy Wilson", () => {
    const w = wilson(95, 100);
    expect(w.value).toBeCloseTo(0.95);
    expect(w.low!).toBeCloseTo(0.8883, 3);
    expect(w.high!).toBeCloseTo(0.9785, 3);
    expect(wilson(0, 0).value).toBeNull();
  });
});

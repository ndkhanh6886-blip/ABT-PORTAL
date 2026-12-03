import { describe, expect, it } from "vitest";
import { describeAttachmentChanges } from "../legalAttachmentAudit";

const pdf = { id: "att-1", name: "cong-van.pdf", dataUrl: "/api/upload?file=a.pdf" };
const docx = { id: "att-2", name: "du-thao.docx", dataUrl: "/api/upload?file=b.docx" };
const png = { id: "att-3", name: "scan.png", dataUrl: "/api/upload?file=c.png" };

const disp = (attachments: any[]) => ({ id: "DISP-1", code: "CV-001", title: "Công văn đóng gói", attachments });

describe("describeAttachmentChanges — nhật ký đính kèm hồ sơ Pháp chế", () => {
  it("logs every file attached to a newly created request", () => {
    const out = describeAttachmentChanges("legal_dispatches", [], [disp([pdf, docx])]);
    expect(out).toHaveLength(1);
    expect(out[0].action).toBe("ATTACH_FILE");
    expect(out[0].details).toContain("CV-001");
    expect(out[0].details).toContain('"cong-van.pdf"');
    expect(out[0].details).toContain('"du-thao.docx"');
  });

  it("logs additions and removals separately", () => {
    const out = describeAttachmentChanges("legal_dispatches", [disp([pdf, docx])], [disp([pdf, png])]);
    expect(out.map((e) => e.action)).toEqual(["ATTACH_FILE", "REMOVE_FILE"]);
    expect(out[0].details).toContain("scan.png");
    expect(out[1].details).toContain("du-thao.docx");
  });

  it("stays silent when attachments are unchanged or for other keys", () => {
    expect(describeAttachmentChanges("legal_dispatches", [disp([pdf])], [{ ...disp([pdf]), title: "Đổi tên" }])).toEqual([]);
    expect(describeAttachmentChanges("legal_contracts", [], [disp([pdf])])).toEqual([]);
    expect(describeAttachmentChanges("legal_dispatches", null, null)).toEqual([]);
  });
});

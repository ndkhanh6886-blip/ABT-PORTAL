import { escHtml, fmtDate, fmtDateTime, fmtQty } from "../api";

export interface PrintableStockDoc {
  code: string;
  doc_type: string;
  status: string;
  warehouse_code: string;
  warehouse_name?: string | null;
  notes: string | null;
  created_at: string;
  posted_at: string | null;
  created_by_name?: string | null;
  posted_by_name?: string | null;
  lines: {
    line_no: number;
    item_code: string;
    item_name: string;
    lot_code: string | null;
    expiry_date?: string | null;
    from_code: string | null;
    to_code: string | null;
    qty: string;
    uom: string;
  }[];
}

const TITLE: Record<string, string> = {
  RECEIPT: "PHIẾU NHẬP KHO",
  RETURN: "PHIẾU NHẬP TRẢ KHO",
  ISSUE: "PHIẾU XUẤT KHO",
  TRANSFER: "PHIẾU ĐIỀU CHUYỂN / CẤP PHÁT KHO",
  ADJUSTMENT: "PHIẾU ĐIỀU CHỈNH TỒN KHO",
  COUNT_ADJUST: "PHIẾU ĐIỀU CHỈNH KIỂM KÊ",
};

/** A paper copy of a document that is not (or no longer) in the books must say so. */
const STAMP: Record<string, string> = { DRAFT: "NHÁP – CHƯA GHI SỔ", CANCELLED: "ĐÃ HỦY", REVERSED: "ĐÃ ĐẢO PHIẾU" };

/** A4 paper copy of a warehouse document. `reason` is the label shown on screen (its leading emoji is dropped). */
export function buildStockDocPrintHtml(d: PrintableStockDoc, reason: string): string {
  const inbound = d.doc_type === "RECEIPT" || d.doc_type === "RETURN";
  const showFrom = d.lines.some((l) => l.from_code);
  const showTo = d.lines.some((l) => l.to_code);
  const stamp = STAMP[d.status];
  const rows = d.lines
    .map(
      (l, i) => `<tr><td class="c">${i + 1}</td><td class="m">${escHtml(l.item_code)}</td><td>${escHtml(l.item_name)}</td>
        <td class="m">${escHtml(l.lot_code ?? "—")}</td><td class="c">${escHtml(fmtDate(l.expiry_date))}</td>
        ${showFrom ? `<td class="m">${escHtml(l.from_code ?? "—")}</td>` : ""}${showTo ? `<td class="m">${escHtml(l.to_code ?? "—")}</td>` : ""}
        <td class="r"><b>${escHtml(fmtQty(l.qty))}</b></td><td class="c">${escHtml(l.uom)}</td></tr>`
    )
    .join("");
  const sign = (title: string, name?: string | null) =>
    `<div><b>${title}</b><br/><i>(Ký, ghi rõ họ tên)</i><div class="space"></div><b>${escHtml(name ?? "")}</b></div>`;
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"/><title>${escHtml(d.code)}</title><style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; }
    body { font-family: "Times New Roman", serif; color: #000; font-size: 13px; margin: 0 auto; padding: 16px; max-width: 800px; }
    .hdr { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; border-bottom: 2px solid #000; padding-bottom: 8px; }
    .hdr .co { display: flex; align-items: center; gap: 12px; } .hdr img { height: 44px; }
    h1 { text-align: center; font-size: 20px; margin: 14px 0 2px; }
    .stamp { text-align: center; } .stamp span { display: inline-block; border: 2px solid #b91c1c; color: #b91c1c; font-weight: bold; padding: 2px 12px; margin-top: 4px; }
    .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 16px; margin: 12px 0; } .meta .full { grid-column: 1 / -1; }
    table { width: 100%; border-collapse: collapse; } thead { display: table-header-group; } tr { page-break-inside: avoid; }
    th, td { border: 1px solid #000; padding: 4px 6px; vertical-align: top; overflow-wrap: anywhere; } th { background: #f1f5f9; overflow-wrap: normal; }
    .c { text-align: center; white-space: nowrap; } .r { text-align: right; white-space: nowrap; } .m { font-family: Consolas, monospace; font-size: 12px; }
    .sigs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; text-align: center; margin-top: 24px; page-break-inside: avoid; } .space { height: 70px; }
    @media print { body { padding: 0; max-width: none; } }
  </style></head><body>
    <div class="hdr"><div class="co"><img src="/logo-abt.png" alt="ABT"/><div><b>CÔNG TY TNHH GIẢI PHÁP Y SINH ABT</b><br/>Nhà máy sản xuất</div></div>
      <div style="text-align:right">Số phiếu: <b class="m">${escHtml(d.code)}</b><br/>Ngày ${d.posted_at ? "ghi sổ" : "lập"}: <b>${escHtml(fmtDateTime(d.posted_at ?? d.created_at))}</b></div></div>
    <h1>${escHtml(TITLE[d.doc_type] ?? "PHIẾU KHO")}</h1>
    ${stamp ? `<div class="stamp"><span>${stamp}</span></div>` : ""}
    <div class="meta">
      <div>Kho ${inbound ? "nhập" : d.doc_type === "ISSUE" ? "xuất" : "lập phiếu"}: <b>${escHtml(d.warehouse_code)}${d.warehouse_name ? ` – ${escHtml(d.warehouse_name)}` : ""}</b></div>
      <div>Nghiệp vụ: <b>${escHtml(reason.replace(/^[^\p{L}]+/u, ""))}</b></div>
      ${d.posted_by_name ? `<div class="full">Người ghi sổ: <b>${escHtml(d.posted_by_name)}</b></div>` : ""}
      <div class="full">Lý do / ghi chú: ${d.notes ? `<b>${escHtml(d.notes)}</b>` : "........................................................................................................"}</div>
    </div>
    <table><thead><tr><th>STT</th><th>Mã vật tư</th><th>Tên vật tư</th><th>Số lô</th><th>Hạn dùng</th>${showFrom ? "<th>Từ vị trí</th>" : ""}${showTo ? "<th>Đến vị trí</th>" : ""}<th>Số lượng</th><th>ĐVT</th></tr></thead>
      <tbody>${rows}</tbody></table>
    <div class="sigs">${sign("Người lập phiếu", d.created_by_name)}${sign(inbound ? "Người giao" : "Thủ kho / Người giao")}${sign(inbound ? "Thủ kho / Người nhận" : "Người nhận")}${sign("Trưởng bộ phận")}</div>
  </body></html>`;
}

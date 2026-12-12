import { escHtml, fmtDate, fmtQty } from "../api";

export interface SummaryRow {
  item_code: string;
  item_name: string;
  uom: string;
  lot_code: string | null;
  opening: number;
  qty_in: number;
  qty_out: number;
  closing: number;
}
export interface SummaryWarehouse {
  code: string;
  name: string;
  rows: SummaryRow[];
}
export interface LineRow {
  date: string;
  doc_code: string;
  flow: string;
  warehouse_code: string;
  item_code: string;
  item_name: string;
  lot_code: string | null;
  expiry_date: string | null;
  qty: number;
  uom: string;
  from_wh: string | null;
  to_wh: string | null;
}

export const periodLabel = (from: string, to: string) => {
  const [y, m] = from.split("-");
  const last = new Date(Number(y), Number(m), 0).getDate();
  return from.endsWith("-01") && to === `${y}-${m}-${String(last).padStart(2, "0")}` ? `THÁNG ${m}/${y}` : `TỪ ${fmtDate(from)} ĐẾN ${fmtDate(to)}`;
};

const q = (n: number) => (Math.abs(n) < 1e-9 ? "" : escHtml(fmtQty(n)));
const sum = (rows: SummaryRow[], k: "opening" | "qty_in" | "qty_out" | "closing") => rows.reduce((s, r) => s + r[k], 0);

function page(title: string, sub: string, body: string, landscape: boolean) {
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"/><title>${escHtml(title)}</title><style>
    @page { size: A4 ${landscape ? "landscape" : "portrait"}; margin: 10mm; }
    * { box-sizing: border-box; }
    body { font-family: "Times New Roman", serif; color: #000; font-size: 12px; margin: 0 auto; padding: 14px; }
    .hdr { display: flex; align-items: center; gap: 12px; border-bottom: 2px solid #000; padding-bottom: 6px; } .hdr img { height: 40px; }
    h1 { text-align: center; font-size: 18px; margin: 12px 0 2px; } .sub { text-align: center; font-style: italic; margin-bottom: 10px; }
    table { width: 100%; border-collapse: collapse; } thead { display: table-header-group; } tr { page-break-inside: avoid; }
    th, td { border: 1px solid #000; padding: 3px 5px; vertical-align: top; overflow-wrap: anywhere; } th { background: #e2e8f0; }
    .c { text-align: center; white-space: nowrap; } .r { text-align: right; white-space: nowrap; } .m { font-family: Consolas, monospace; font-size: 11px; }
    tr.wh td { background: #f1f5f9; font-weight: bold; } tr.tot td { font-weight: bold; background: #f8fafc; } .neg { color: #b91c1c; }
    .sigs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; text-align: center; margin-top: 20px; page-break-inside: avoid; } .space { height: 64px; }
    @media print { body { padding: 0; } }
  </style></head><body>
    <div class="hdr"><img src="/logo-abt.png" alt="ABT"/><div><b>CÔNG TY TNHH GIẢI PHÁP Y SINH ABT</b><br/>Nhà máy sản xuất</div></div>
    <h1>${escHtml(title)}</h1><div class="sub">${escHtml(sub)}</div>
    ${body}
    <div class="sigs"><div><b>Người lập</b><br/><i>(Ký, ghi rõ họ tên)</i><div class="space"></div></div><div><b>Thủ kho</b><br/><i>(Ký, ghi rõ họ tên)</i><div class="space"></div></div><div><b>Trưởng bộ phận</b><br/><i>(Ký, ghi rõ họ tên)</i><div class="space"></div></div></div>
  </body></html>`;
}

/** "TỔNG HỢP TỒN KHO": đầu kỳ / nhập / xuất / cuối kỳ (số lượng), nhóm theo kho, A4 ngang. */
export function buildSummaryPrintHtml(whs: SummaryWarehouse[], from: string, to: string, byLot: boolean): string {
  const cols = byLot ? 9 : 8;
  const body = whs
    .map((w) => {
      const rows = w.rows
        .map(
          (r, i) => `<tr><td class="c">${i + 1}</td><td class="m">${escHtml(r.item_code)}</td><td>${escHtml(r.item_name)}</td>${byLot ? `<td class="m">${escHtml(r.lot_code ?? "—")}</td>` : ""}
            <td class="c">${escHtml(r.uom)}</td><td class="r">${q(r.opening)}</td><td class="r">${q(r.qty_in)}</td><td class="r">${q(r.qty_out)}</td>
            <td class="r${r.closing < -1e-9 ? " neg" : ""}"><b>${q(r.closing)}</b></td></tr>`
        )
        .join("");
      return `<tr class="wh"><td colspan="${cols}">Kho: ${escHtml(w.code)} – ${escHtml(w.name)} (${w.rows.length} dòng)</td></tr>${rows}
        <tr class="tot"><td colspan="${byLot ? 5 : 4}" class="r">Cộng kho ${escHtml(w.code)}</td><td class="r">${q(sum(w.rows, "opening"))}</td><td class="r">${q(sum(w.rows, "qty_in"))}</td><td class="r">${q(sum(w.rows, "qty_out"))}</td><td class="r">${q(sum(w.rows, "closing"))}</td></tr>`;
    })
    .join("");
  const table = `<table><thead><tr><th>STT</th><th>Mã hàng</th><th>Tên hàng</th>${byLot ? "<th>Số lô</th>" : ""}<th>ĐVT</th><th>Tồn đầu kỳ</th><th>Nhập trong kỳ</th><th>Xuất trong kỳ</th><th>Tồn cuối kỳ</th></tr></thead><tbody>${body || `<tr><td colspan="${cols}" class="c">Không có phát sinh</td></tr>`}</tbody></table>
    <p style="margin-top:6px"><i>Số lượng theo đơn vị tính gốc. Cất kệ / đổi vị trí trong cùng kho không tính là nhập hay xuất.</i></p>`;
  return page("TỔNG HỢP NHẬP – XUẤT – TỒN KHO", `${periodLabel(from, to)}${whs.length === 1 ? ` · Kho ${whs[0].code} – ${whs[0].name}` : ""}`, table, true);
}

/** "THỐNG KÊ NHẬP KHO / XUẤT KHO": từng dòng phát sinh trong kỳ. */
export function buildLinesPrintHtml(rows: LineRow[], direction: "IN" | "OUT", from: string, to: string, whLabel: string): string {
  const inbound = direction === "IN";
  const body = rows
    .map(
      (r, i) => `<tr><td class="c">${i + 1}</td><td class="c">${escHtml(fmtDate(r.date))}</td><td class="m">${escHtml(r.doc_code)}</td><td class="m">${escHtml(r.item_code)}</td>
        <td>${escHtml(r.item_name)}</td><td class="m">${escHtml(r.lot_code ?? "—")}</td><td class="c">${escHtml(fmtDate(r.expiry_date))}</td>
        <td class="r"><b>${q(r.qty)}</b></td><td class="c">${escHtml(r.uom)}</td><td>${escHtml(r.flow)}${(inbound ? r.from_wh : r.to_wh) && (inbound ? r.from_wh : r.to_wh) !== r.warehouse_code ? ` (${inbound ? "từ" : "đến"} ${escHtml((inbound ? r.from_wh : r.to_wh)!)})` : ""}</td>
        <td class="m">${escHtml(r.warehouse_code)}</td></tr>`
    )
    .join("");
  const table = `<table><thead><tr><th>STT</th><th>Ngày</th><th>Số phiếu</th><th>Mã hàng</th><th>Tên hàng</th><th>Số lô</th><th>Hạn dùng</th><th>SL ${inbound ? "nhập" : "xuất"}</th><th>ĐVT</th><th>Nghiệp vụ</th><th>Kho</th></tr></thead>
    <tbody>${body || `<tr><td colspan="11" class="c">Không có phát sinh</td></tr>`}</tbody></table><p style="margin-top:6px">Tổng số dòng: <b>${rows.length}</b></p>`;
  return page(`THỐNG KÊ ${inbound ? "NHẬP" : "XUẤT"} KHO – ${periodLabel(from, to)}`, whLabel, table, true);
}

/** Rows (array of arrays) for the Excel sheet of the summary report. */
export function summarySheet(whs: SummaryWarehouse[], from: string, to: string, byLot: boolean): (string | number | null)[][] {
  const head = ["Kho", "Mã hàng", "Tên hàng", ...(byLot ? ["Số lô"] : []), "ĐVT", "Tồn đầu kỳ", "Nhập trong kỳ", "Xuất trong kỳ", "Tồn cuối kỳ"];
  const out: (string | number | null)[][] = [[`TỔNG HỢP NHẬP – XUẤT – TỒN KHO ${periodLabel(from, to)}`], [], head];
  for (const w of whs) {
    for (const r of w.rows) out.push([w.code, r.item_code, r.item_name, ...(byLot ? [r.lot_code] : []), r.uom, r.opening, r.qty_in, r.qty_out, r.closing]);
    out.push([`Cộng ${w.code}`, null, null, ...(byLot ? [null] : []), null, sum(w.rows, "opening"), sum(w.rows, "qty_in"), sum(w.rows, "qty_out"), sum(w.rows, "closing")]);
  }
  return out;
}

export function linesSheet(rows: LineRow[], direction: "IN" | "OUT", from: string, to: string): (string | number | null)[][] {
  return [
    [`THỐNG KÊ ${direction === "IN" ? "NHẬP" : "XUẤT"} KHO ${periodLabel(from, to)}`],
    [],
    ["STT", "Ngày", "Số phiếu", "Kho", "Mã hàng", "Tên hàng", "Số lô", "Hạn dùng", direction === "IN" ? "SL nhập" : "SL xuất", "ĐVT", "Nghiệp vụ", direction === "IN" ? "Từ kho" : "Đến kho"],
    ...rows.map((r, i) => [i + 1, fmtDate(r.date), r.doc_code, r.warehouse_code, r.item_code, r.item_name, r.lot_code, r.expiry_date ? fmtDate(r.expiry_date) : null, r.qty, r.uom, r.flow, direction === "IN" ? r.from_wh : r.to_wh]),
  ];
}

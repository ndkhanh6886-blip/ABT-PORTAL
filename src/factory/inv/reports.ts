import { z } from "zod/v3";
import type { Tx } from "../core/db";
import { authorizeAnywhere, type AuthzActor } from "../core/authz";
import { forbidden } from "../core/errors";
import { parseInput } from "../core/records";
import { ITEM_TYPES } from "../master/schemas";
import { viewableWarehouses } from "./queries";
import "./permissions";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "ngày dạng YYYY-MM-DD");
const reportSchema = z
  .object({
    from: isoDate,
    to: isoDate,
    warehouse_id: z.string().uuid().optional().or(z.literal("")).transform((v) => v || null),
    item_type: z.enum(ITEM_TYPES).optional().or(z.literal("")).transform((v) => v || null),
    q: z.string().trim().max(100).optional().transform((v) => v || null),
    by_lot: z
      .union([z.boolean(), z.string()])
      .optional()
      .transform((v) => v === true || v === "1" || v === "true"),
  })
  .refine((d) => d.from <= d.to, { message: "Từ ngày phải trước hoặc bằng đến ngày", path: ["from"] })
  .refine((d) => Date.parse(d.to) - Date.parse(d.from) <= 400 * 86_400_000, { message: "Kỳ báo cáo tối đa 400 ngày", path: ["to"] });

async function scope(tx: Tx, actor: AuthzActor, warehouseId: string | null) {
  await authorizeAnywhere(tx, actor, "inv.stock.view");
  const all = (await viewableWarehouses(tx, actor)) as { id: string; code: string; name: string }[];
  const list = warehouseId ? all.filter((w) => w.id === warehouseId) : all;
  if (warehouseId && !list.length) throw forbidden("Bạn không được xem kho này.");
  return list;
}

/**
 * Movement lines of the chosen warehouses, from the stock ledger. A move between two locations of the same warehouse
 * (cất kệ, đổi vị trí) is not an inflow or outflow of that warehouse and is left out. A reversal counts against the
 * column of the movement it cancels (đảo phiếu xuất làm giảm xuất, không thành nhập).
 */
const MOVES = `
  SELECT loc.warehouse_id, sl.item_id, sl.lot_id, sl.qty_delta_base AS q,
         (sl.posted_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d,
         (sd.reason_code = 'REVERSAL') AS rev, sd.id AS doc_id, sd.code AS doc_code, sd.doc_type, sd.reason_code,
         sd.notes, dl.from_location_id, dl.to_location_id
    FROM inv.stock_ledger sl
    JOIN master.location loc ON loc.id = sl.location_id
    JOIN inv.stock_document_line dl ON dl.id = sl.document_line_id
    JOIN inv.stock_document sd ON sd.id = dl.document_id
    LEFT JOIN master.location fl ON fl.id = dl.from_location_id
    LEFT JOIN master.location tl ON tl.id = dl.to_location_id
   WHERE loc.warehouse_id = ANY($1::uuid[])
     AND sl.posted_at < (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
     AND NOT coalesce(fl.warehouse_id = tl.warehouse_id, false)`;

const ITEM_FILTER = `($4::text IS NULL OR i.item_type = $4) AND ($5::text IS NULL OR i.code ILIKE $5 OR i.name ILIKE $5)`;

export interface MovementRow {
  item_id: string;
  item_code: string;
  item_name: string;
  item_type: string;
  uom: string;
  lot_code: string | null;
  opening: number;
  qty_in: number;
  qty_out: number;
  closing: number;
}

/** Tổng hợp Nhập – Xuất – Tồn của từng kho trong kỳ [from, to] (theo ngày giờ Việt Nam), theo vật tư hoặc theo lô. */
export async function stockMovementSummary(tx: Tx, actor: AuthzActor, input: unknown) {
  const d = parseInput(reportSchema, input);
  const whs = await scope(tx, actor, d.warehouse_id);
  if (!whs.length) return { ...d, warehouses: [] };
  const lot = d.by_lot ? ", m.lot_id" : "";
  const rows = (
    await tx.query(
      `WITH m AS (${MOVES})
       SELECT m.warehouse_id, i.id AS item_id, i.code AS item_code, i.name AS item_name, i.item_type, i.base_uom AS uom,
              ${d.by_lot ? "max(l.code)" : "NULL"} AS lot_code,
              coalesce(sum(m.q) FILTER (WHERE m.d < $2), 0)::float AS opening,
              coalesce(sum(CASE WHEN m.d >= $2 AND ((NOT m.rev AND m.q > 0) OR (m.rev AND m.q < 0)) THEN m.q END), 0)::float AS qty_in,
              coalesce(-sum(CASE WHEN m.d >= $2 AND ((NOT m.rev AND m.q < 0) OR (m.rev AND m.q > 0)) THEN m.q END), 0)::float AS qty_out
         FROM m JOIN master.item i ON i.id = m.item_id
         LEFT JOIN inv.lot l ON l.id = m.lot_id
        WHERE ${ITEM_FILTER}
        GROUP BY m.warehouse_id, i.id${lot}
       HAVING abs(coalesce(sum(m.q) FILTER (WHERE m.d < $2), 0)) > 1e-9 OR bool_or(m.d >= $2)
        ORDER BY i.code, lot_code`,
      [whs.map((w) => w.id), d.from, d.to, d.item_type, d.q ? `%${d.q}%` : null]
    )
  ).rows;
  const round = (n: number) => Math.round(n * 1e6) / 1e6;
  return {
    ...d,
    warehouses: whs
      .map((w) => {
        const list: MovementRow[] = rows
          .filter((r) => r.warehouse_id === w.id)
          .map(({ warehouse_id: _w, ...r }) => ({ ...r, opening: round(r.opening), qty_in: round(r.qty_in), qty_out: round(r.qty_out), closing: round(r.opening + r.qty_in - r.qty_out) }));
        return { id: w.id, code: w.code, name: w.name, rows: list };
      })
      .filter((w) => w.rows.length),
  };
}

const REASON_FLOW: Record<string, string> = {
  PURCHASE: "Nhập mua hàng",
  PRODUCTION_OUTPUT: "Nhập thành phẩm sản xuất",
  INITIAL_BALANCE: "Tồn đầu kỳ",
  INTERNAL_SUPPLY: "Nhập hàng phòng SX nội bộ",
  MANUAL_RECEIPT: "Nhập tay vào biệt trữ",
  CUSTOMER_RETURN: "Khách trả về",
  DEPT_SUPPLY: "Cấp phát liên kho",
  INTER_WAREHOUSE: "Điều chuyển kho",
  REPLENISHMENT: "Bổ sung tồn kho nhánh",
  PRODUCTION: "Xuất cho sản xuất",
  RND: "Xuất cho R&D",
  QC_SAMPLE: "Xuất mẫu QC",
  SCRAP: "Xuất hủy",
  RETURN_TO_SUPPLIER: "Trả nhà cung cấp",
  DELIVERY: "Xuất giao hàng",
  COUNT_DIFF: "Chênh lệch kiểm kê",
  DAMAGE: "Hư hỏng / hao hụt",
  REVERSAL: "Đảo phiếu",
};

/** Chi tiết từng dòng nhập (`direction` IN) hoặc xuất (OUT) của các kho trong kỳ, kiểu "Thống kê nhập kho thành phẩm tháng…". */
export async function stockMovementLines(tx: Tx, actor: AuthzActor, input: unknown) {
  const d = parseInput(reportSchema.and(z.object({ direction: z.enum(["IN", "OUT"]) })), input);
  const whs = await scope(tx, actor, d.warehouse_id);
  if (!whs.length) return { ...d, rows: [] };
  const sign = d.direction === "IN" ? ">" : "<";
  const rows = (
    await tx.query(
      `WITH m AS (${MOVES})
       SELECT m.d::text AS date, m.doc_code, m.doc_type, m.reason_code, m.notes, w.code AS warehouse_code,
              i.code AS item_code, i.name AS item_name, i.item_type, i.base_uom AS uom, l.code AS lot_code, l.expiry_date::text AS expiry_date,
              abs(m.q)::float AS qty,
              (SELECT fw.code FROM master.location x JOIN master.warehouse fw ON fw.id = x.warehouse_id WHERE x.id = m.from_location_id) AS from_wh,
              (SELECT tw.code FROM master.location x JOIN master.warehouse tw ON tw.id = x.warehouse_id WHERE x.id = m.to_location_id) AS to_wh
         FROM m JOIN master.item i ON i.id = m.item_id JOIN master.warehouse w ON w.id = m.warehouse_id
         LEFT JOIN inv.lot l ON l.id = m.lot_id
        WHERE m.d >= $2 AND NOT m.rev AND m.q ${sign} 0 AND ${ITEM_FILTER}
        ORDER BY m.d, m.doc_code, i.code
        LIMIT 5000`,
      [whs.map((w) => w.id), d.from, d.to, d.item_type, d.q ? `%${d.q}%` : null]
    )
  ).rows.map((r) => ({ ...r, flow: REASON_FLOW[r.reason_code] ?? r.reason_code }));
  return { ...d, rows };
}

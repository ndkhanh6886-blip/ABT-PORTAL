import { z } from "zod/v3";
import type { Tx } from "../core/db";
import { writeAudit } from "../core/audit";
import { authorizeAnywhereOneOf, type AuthzActor } from "../core/authz";
import { invalid, notFound } from "../core/errors";
import { insertRecord, parseInput } from "../core/records";
import { runTransition } from "../core/stateMachine";
import { createStockDocument, stockDocumentMachine } from "../inv/documents";
import { createLot } from "../inv/lots";
import "./permissions";
import "../inv/permissions";

/**
 * Hàng một phòng của khối Kỹ thuật (Oligo…) làm theo đề nghị (PR) của phòng khác:
 * giao → phiếu nhập Kho Tổng ở trạng thái nháp, chờ Cung ứng nhập → lô biệt trữ chờ QC → QC đạt → Cung ứng cấp phát
 * sang kho phòng đề nghị. Nguyên liệu vào Kho Tổng phải qua QC mới được cấp phát.
 */
export const INTERNAL_SUPPLY_REASON = "INTERNAL_SUPPLY";
const SOURCE = "INTERNAL_ORDER";
const CENTRAL = "KHO-TONG";
const MANAGERS = ["inv.document.post", "purchase.po.manage"];

async function centralWarehouse(tx: Tx) {
  const wh = (await tx.query("SELECT id, code, name FROM master.warehouse WHERE code = $1 AND status = 'ACTIVE'", [CENTRAL])).rows[0];
  if (!wh) throw invalid("Chưa có Kho Tổng (KHO-TONG) đang hoạt động.");
  return wh as { id: string; code: string; name: string };
}

/** First active location of a warehouse, quarantine (biệt trữ) or shelf; created when the warehouse has none. */
async function locationOf(tx: Tx, actor: AuthzActor, warehouseId: string, quarantine: boolean): Promise<string> {
  const pick = async () =>
    (await tx.query("SELECT id FROM master.location WHERE warehouse_id = $1 AND is_quarantine = $2 AND status = 'ACTIVE' ORDER BY code LIMIT 1", [warehouseId, quarantine]))
      .rows[0]?.id as string | undefined;
  const found = await pick();
  if (found) return found;
  const code = quarantine ? "BT-CUNG-UNG" : "A1-CUNG-UNG";
  if (!(await tx.query("SELECT 1 FROM master.location WHERE warehouse_id = $1 AND code = $2", [warehouseId, code])).rowCount) {
    await insertRecord(tx, actor, "master.location", "location", {
      warehouse_id: warehouseId, code, name: quarantine ? "Khu biệt trữ chờ QC" : "Vị trí nhận cấp phát", temperature_condition: "RT", is_quarantine: quarantine,
    });
  }
  const made = await pick();
  if (!made) throw invalid(`Kho chưa có vị trí ${quarantine ? "biệt trữ" : "lưu trữ"} đang hoạt động.`);
  return made;
}

const letters = (v: unknown) => String(v ?? "").toUpperCase();

/**
 * Item an Oligo sequence is supplied as: the item of the PR line it was ordered for (dòng đơn nội bộ), so QC uses that
 * item's specification and the requesting department receives what it asked for. Matched by "[tên trình tự]" in the
 * line's name (a split tube "-1" / "-2" uses its parent's name); a single-line order needs no match.
 */
export function lineForSequence<L extends { item_id: string | null; kd_item_name: string | null }>(lines: L[], names: string[]): L | null {
  const withItem = lines.filter((l) => l.item_id);
  for (const n of names.filter(Boolean)) {
    const hit = withItem.filter((l) => letters(l.kd_item_name).includes(`[${letters(n)}]`));
    if (hit.length === 1) return hit[0];
  }
  const items = new Set(withItem.map((l) => l.item_id));
  return items.size === 1 ? withItem[0] : null;
}

/**
 * Oligo giao đơn phòng ban: mỗi trình tự thành một lô biệt trữ (mã lô = mã trình tự) trên phiếu nhập Kho Tổng ở trạng
 * thái nháp. Chưa vào kho cho tới khi Cung ứng bấm nhập.
 */
export async function stageOligoForSupply(
  tx: Tx,
  actor: AuthzActor,
  input: {
    order: { id: string; code: string };
    internalOrder: { id: string; code: string; kd_po_code: string | null; kd_so_code: string | null };
    sequences: { id: string; code: string; name: string; scale_code: string; purification: string; tube_count: number }[];
    notes?: string | null;
  }
) {
  const wh = await centralWarehouse(tx);
  const bt = await locationOf(tx, actor, wh.id, true);
  const lines = (
    await tx.query("SELECT item_id, kd_item_name FROM intake.internal_order_line WHERE order_id = $1 ORDER BY line_no", [input.internalOrder.id])
  ).rows as { item_id: string | null; kd_item_name: string | null }[];
  const docLines = [];
  for (const s of input.sequences) {
    const parent = (
      await tx.query("SELECT p.name FROM oligo.oligo_sequence s JOIN oligo.oligo_sequence p ON p.id = s.parent_sequence_id WHERE s.id = $1", [s.id])
    ).rows[0]?.name as string | undefined;
    const line = lineForSequence(lines, [s.name, parent ?? "", s.name.replace(/-\d+$/, "")]);
    let item = line
      ? (await tx.query("SELECT id, code, base_uom FROM master.item WHERE id = $1", [line.item_id])).rows[0]
      : (await tx.query("SELECT id, code, base_uom FROM master.item WHERE lower(code) = lower($1)", [`OLI-${s.code}`])).rows[0];
    if (!item) {
      item = (
        await tx.query(
          `INSERT INTO master.item (code, name, item_type, base_uom, tracking, shelf_life_days, storage_temp, receipt_qc_required, status, created_by, updated_by)
           VALUES ($1, $2, 'SEMI_FINISHED', 'tube', 'LOT', 365, '-20°C', true, 'ACTIVE', $3, $3)
           ON CONFLICT (code) DO UPDATE SET updated_at = now() RETURNING id, code, base_uom`,
          [`OLI-${s.code}`.toUpperCase(), `${s.name} (${s.scale_code} · ${s.purification})`, actor.userId]
        )
      ).rows[0];
    }
    let lot = (await tx.query("SELECT id, status FROM inv.lot WHERE item_id = $1 AND lower(code) = lower($2)", [item.id, s.code])).rows[0];
    if (lot) {
      const held = (await tx.query("SELECT 1 FROM inv.stock_balance WHERE lot_id = $1 AND qty_on_hand > 0", [lot.id])).rowCount;
      if (held || lot.status === "REJECTED") throw invalid(`Lô ${s.code} đã có trong kho hoặc đã bị loại, không giao lại được.`);
    } else {
      lot = await createLot(tx, actor, { item_id: item.id, origin: "SYNTHESIS", code: s.code, origin_entity_type: "OLIGO_SEQUENCE", origin_entity_id: s.id });
    }
    docLines.push({ item_id: item.id, lot_id: lot.id, to_location_id: bt, qty: Math.max(1, Number(s.tube_count) || 1), uom: item.base_uom || "tube" });
  }
  const doc = await createStockDocument(
    tx,
    actor,
    {
      doc_type: "RECEIPT",
      reason_code: INTERNAL_SUPPLY_REASON,
      warehouse_id: wh.id,
      source_entity_type: SOURCE,
      source_entity_id: input.internalOrder.id,
      notes: `Oligo ${input.order.code} giao theo ${input.internalOrder.kd_so_code ?? input.internalOrder.kd_po_code ?? input.internalOrder.code}${input.notes ? ` · ${input.notes}` : ""}`,
      lines: docLines,
    },
    { trusted: true }
  );
  return { id: doc.id as string, code: doc.code as string };
}

async function requestOf(tx: Tx, internalOrderId: string) {
  return (
    await tx.query(
      `SELECT io.code AS io_code, io.kd_po_code, pr.id AS pr_id, pr.code AS pr_code, pr.target_warehouse_id,
              w.code AS target_warehouse_code, w.name AS target_warehouse_name, ou.name AS requester_name
         FROM intake.internal_order io
         LEFT JOIN purchase.purchase_request pr ON pr.code = io.kd_so_code
         LEFT JOIN master.warehouse w ON w.id = pr.target_warehouse_id
         LEFT JOIN core.org_unit ou ON ou.id = pr.org_unit_id
        WHERE io.id = $1`,
      [internalOrderId]
    )
  ).rows[0];
}

async function lockDoc(tx: Tx, id: string) {
  const doc = (await tx.query("SELECT * FROM inv.stock_document WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!doc || doc.reason_code !== INTERNAL_SUPPLY_REASON || doc.source_entity_type !== SOURCE) throw notFound("phiếu hàng nội bộ");
  return doc;
}

const docSchema = z.object({ document_id: z.string().uuid() });

/** Cung ứng nhập Kho Tổng: hàng vào khu biệt trữ, lô hiện trong hàng chờ QC. */
export async function receiveInternalSupply(tx: Tx, actor: AuthzActor, input: unknown) {
  await authorizeAnywhereOneOf(tx, actor, MANAGERS);
  const d = parseInput(docSchema, input);
  const doc = await lockDoc(tx, d.document_id);
  if (doc.status !== "DRAFT") throw invalid(`Phiếu ${doc.code} đã nhập kho rồi.`);
  await runTransition(tx, stockDocumentMachine, actor, { id: doc.id, action: "post", expectedVersion: doc.version }, { trusted: true });
  await writeAudit(tx, actor, { entityType: "stock_document", entityId: doc.id, action: "receive_internal_supply" });
  return { code: doc.code };
}

/** QC đã đạt: Cung ứng cấp phát các lô của phiếu đang ở Kho Tổng sang kho phòng đề nghị. */
export async function issueInternalSupply(tx: Tx, actor: AuthzActor, input: unknown) {
  await authorizeAnywhereOneOf(tx, actor, MANAGERS);
  const d = parseInput(docSchema, input);
  const doc = await lockDoc(tx, d.document_id);
  if (doc.status !== "POSTED") throw invalid(`Phiếu ${doc.code} chưa nhập Kho Tổng.`);
  const req = await requestOf(tx, doc.source_entity_id);
  if (!req?.target_warehouse_id) throw invalid(`Không tìm thấy đề nghị ${req?.kd_po_code ?? ""} và kho nhận của phòng đề nghị.`);
  const stock = (
    await tx.query(
      `SELECT b.item_id, b.lot_id, b.location_id, b.qty_on_hand::float AS qty, l.status, l.code, i.base_uom
         FROM inv.stock_balance b
         JOIN inv.lot l ON l.id = b.lot_id
         JOIN master.item i ON i.id = b.item_id
         JOIN master.location loc ON loc.id = b.location_id
        WHERE loc.warehouse_id = $1 AND b.qty_on_hand > 0
          AND b.lot_id IN (SELECT lot_id FROM inv.stock_document_line WHERE document_id = $2)
        ORDER BY l.code`,
      [doc.warehouse_id, doc.id]
    )
  ).rows;
  const ready = stock.filter((s) => s.status === "RELEASED");
  if (!ready.length) {
    const waiting = stock.map((s) => s.code);
    throw invalid(waiting.length ? `Các lô ${waiting.join(", ")} chưa được QC giải phóng.` : "Các lô của phiếu này không còn ở Kho Tổng.");
  }
  const to = await locationOf(tx, actor, req.target_warehouse_id, false);
  const tr = await createStockDocument(
    tx,
    actor,
    {
      doc_type: "TRANSFER",
      reason_code: "DEPT_SUPPLY",
      warehouse_id: doc.warehouse_id,
      source_entity_type: SOURCE,
      source_entity_id: doc.source_entity_id,
      notes: `Cấp phát cho ${req.requester_name ?? req.target_warehouse_code} theo ${req.pr_code ?? req.kd_po_code} (nhập Kho Tổng ở phiếu ${doc.code})`,
      lines: ready.map((s) => ({ item_id: s.item_id, lot_id: s.lot_id, from_location_id: s.location_id, to_location_id: to, qty: s.qty, uom: s.base_uom })),
    },
    { trusted: true }
  );
  await runTransition(tx, stockDocumentMachine, actor, { id: tr.id, action: "post", expectedVersion: tr.version }, { trusted: true });
  return { code: tr.code as string, lots: ready.map((s) => s.code), waiting: stock.filter((s) => s.status !== "RELEASED").map((s) => s.code), to: req.target_warehouse_code };
}

/** Phiếu hàng nội bộ còn việc của Cung ứng (chờ nhập, chờ QC, chờ cấp phát) và các phiếu xong trong 30 ngày. */
export async function listInternalSupply(tx: Tx, actor: AuthzActor) {
  await authorizeAnywhereOneOf(tx, actor, [...MANAGERS, "purchase.pr.approve", "inv.stock.view"]);
  const docs = (
    await tx.query(
      `SELECT d.id, d.code, d.status, d.notes, d.created_at, d.posted_at, d.warehouse_id, d.source_entity_id
         FROM inv.stock_document d
        WHERE d.reason_code = $1 AND d.source_entity_type = $2 AND d.status IN ('DRAFT', 'POSTED')
          AND d.created_at > now() - interval '180 days'
        ORDER BY d.created_at DESC LIMIT 200`,
      [INTERNAL_SUPPLY_REASON, SOURCE]
    )
  ).rows;
  const out = [];
  for (const doc of docs) {
    const lines = (
      await tx.query(
        `SELECT dl.line_no, dl.qty::float AS qty, dl.uom, l.id AS lot_id, l.code AS lot_code, l.status AS lot_status,
                i.code AS item_code, i.name AS item_name,
                coalesce((SELECT sum(b.qty_on_hand) FROM inv.stock_balance b JOIN master.location loc ON loc.id = b.location_id
                           WHERE b.lot_id = l.id AND loc.warehouse_id = $2), 0)::float AS in_central,
                (SELECT t.code FROM qms.qc_test t WHERE t.entity_type = 'LOT' AND t.entity_id = l.id ORDER BY t.created_at DESC LIMIT 1) AS qc_code
           FROM inv.stock_document_line dl JOIN inv.lot l ON l.id = dl.lot_id JOIN master.item i ON i.id = dl.item_id
          WHERE dl.document_id = $1 ORDER BY dl.line_no`,
        [doc.id, doc.warehouse_id]
      )
    ).rows.map((l) => ({
      ...l,
      stage:
        doc.status === "DRAFT" ? "TO_RECEIVE"
        : l.lot_status === "REJECTED" ? "REJECTED"
        : l.in_central <= 0 ? "ISSUED"
        : l.lot_status === "RELEASED" ? "TO_ISSUE"
        : "IN_QC",
    }));
    const done = lines.every((l) => l.stage === "ISSUED" || l.stage === "REJECTED");
    if (done && new Date(doc.posted_at ?? doc.created_at).getTime() < Date.now() - 30 * 86_400_000) continue;
    out.push({ ...doc, ...(await requestOf(tx, doc.source_entity_id)), lines, done });
  }
  return out;
}

/** SQL: lô nằm trên phiếu hàng nội bộ Cung ứng chưa nhập (chưa vào kho nên QC chưa nhận). */
export const awaitingSupplyReceiptLotSql = (alias: string) =>
  `EXISTS (SELECT 1 FROM inv.stock_document_line sdl JOIN inv.stock_document sd ON sd.id = sdl.document_id
            WHERE sdl.lot_id = ${alias}.id AND sd.reason_code = '${INTERNAL_SUPPLY_REASON}' AND sd.status = 'DRAFT')`;

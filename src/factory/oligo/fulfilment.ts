import { z } from "zod/v3";
import type { Tx } from "../core/db";
import { writeAudit } from "../core/audit";
import { authorize, registerPermissions, type AuthzActor } from "../core/authz";
import { addDays, vnToday } from "../core/dates";
import { invalid, notFound } from "../core/errors";
import { nextNumber } from "../core/numbering";
import { enqueueEvent } from "../core/outbox";
import { parseInput } from "../core/records";
import { runTransition } from "../core/stateMachine";
import { createStockDocument, stockDocumentMachine } from "../inv/documents";
import { createLot } from "../inv/lots";
import { syncOrderStatus } from "../intake/shipments";
import { stageOligoForSupply } from "../purchase/internalSupply";
import { isDeptInternalOrder } from "@/frontend/utils/internalOrder";
import { registerNcrSubject, type Ncr } from "../qms/ncr";
import { analyze, pyRound } from "./analyzer";
import { loadCatalog } from "./catalog";
import { insertSequence, recomputeOrdersOf, visibleOligoUnits } from "./orders";
import { openRecord } from "./postProcess";
import { recalcSequencesForLabels } from "./recalc";
import { sequenceMachine } from "./sequences";

registerPermissions([{ code: "oligo.delivery.manage", description: "In nhãn ống Oligo, giao Oligo cho Kinh doanh / bàn giao nội bộ" }]);

const lockSeq = async (tx: Tx, id: string) => {
  const s = (await tx.query("SELECT * FROM oligo.oligo_sequence WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!s) throw notFound("trình tự");
  return s;
};
const move = (tx: Tx, actor: AuthzActor, s: { id: string; version: number }, action: string, reason?: string, trusted = false) =>
  runTransition(tx, sequenceMachine, actor, { id: s.id, action, expectedVersion: s.version, reason }, { trusted });
const reachedQc = async (tx: Tx, seqId: string) =>
  Boolean((await tx.query("SELECT 1 FROM oligo.post_process WHERE sequence_id = $1 AND status = 'SUBMITTED'", [seqId])).rowCount);

// ---- NCR on a sequence: the approved disposition decides what happens next ----

async function dispositionProblem(tx: Tx, s: any, disposition: string): Promise<string | null> {
  if (s.status !== "FAILED") return `Trình tự ${s.code} không ở trạng thái Lỗi.`;
  if (disposition === "RETURN_TO_SUPPLIER") return "Trả nhà cung cấp không áp dụng cho Oligo tự tổng hợp.";
  if ((disposition === "REWORK" || disposition === "USE_AS_IS") && !(await reachedQc(tx, s.id))) {
    return `Trình tự ${s.code} lỗi ở bước tổng hợp (chưa có sản phẩm để làm lại / đặc cách): chỉ tổng hợp lại hoặc hủy.`;
  }
  if (disposition === "RESYNTHESIZE") {
    const again = await tx.query("SELECT 1 FROM oligo.oligo_sequence WHERE parent_sequence_id = $1 AND relation = 'RESYNTH' AND status <> 'CANCELLED'", [s.id]);
    if (again.rowCount) return `Trình tự ${s.code} đã có bản tổng hợp lại.`;
  }
  return null;
}

/** RESYNTHESIZE: a new pending sequence (a pool master is replaced in its pool, so the members follow the new synthesis). */
async function resynthesize(tx: Tx, actor: AuthzActor, s: any, ncr: Ncr) {
  const cleanRaw = s.normalized_sequence || s.raw_sequence;
  const a = analyze(cleanRaw, await loadCatalog(tx));
  const master = s.relation === "POOL_MASTER";
  const n = await insertSequence(tx, actor, {
    order_id: s.order_id, org_unit_id: s.org_unit_id, line_no: s.line_no, name: s.name, raw: cleanRaw, a,
    scale_code: s.scale_code, purification: s.purification, format: s.format,
    parent_sequence_id: master ? null : s.id, relation: master ? "POOL_MASTER" : "RESYNTH",
  });
  await tx.query("UPDATE oligo.oligo_sequence SET notes = $2 WHERE id = $1", [n.id, `Tổng hợp lại ${s.code} theo NCR ${ncr.code}`]);
  if (master) await tx.query("UPDATE oligo.oligo_pool SET master_sequence_id = $2 WHERE master_sequence_id = $1", [s.id, n.id]);
  await writeAudit(tx, actor, { entityType: "oligo_sequence", entityId: s.id, action: "resynthesize", changes: { resynthesis: [null, n.code] }, reason: `NCR ${ncr.code}` });
  return n;
}

registerNcrSubject("OLIGO_SEQUENCE", {
  check: async (tx, ncr, disposition) => {
    const s = (await tx.query("SELECT * FROM oligo.oligo_sequence WHERE id = $1", [ncr.entity_id])).rows[0];
    return s ? dispositionProblem(tx, s, disposition) : "Không tìm thấy trình tự của NCR.";
  },
  onApproved: async (tx, actor, ncr) => {
    const s = await lockSeq(tx, ncr.entity_id);
    const problem = await dispositionProblem(tx, s, ncr.disposition);
    if (problem) throw invalid(problem, undefined, "DISPOSITION_FIT");
    const why = `NCR ${ncr.code}: ${ncr.disposition}`;
    if (ncr.disposition === "RESYNTHESIZE") await resynthesize(tx, actor, s, ncr);
    else if (ncr.disposition === "REWORK") {
      // the measured product goes back to post-processing (e.g. re-purification) and is measured and tested again
      const old = (await tx.query("UPDATE oligo.post_process SET status = 'VOID', version = version + 1, updated_at = now() WHERE sequence_id = $1 AND status = 'SUBMITTED' RETURNING *", [s.id])).rows[0];
      await move(tx, actor, s, "rework", why, true);
      await openRecord(tx, actor, { sequence_id: s.id, batch_id: old.batch_id, purification: old.purification, format: old.format, notes: `Làm lại theo NCR ${ncr.code}` });
    } else if (ncr.disposition === "USE_AS_IS") await move(tx, actor, s, "concession", why, true);
    // SCRAP: the sequence stays failed
    await recomputeOrdersOf(tx, actor, [s.id]);
  },
});

// ---- tube labels ----

/** Sequences whose tubes may be labelled: in post-processing / QC (shown as not released) or completed. */
const LABEL_STATUSES = ["POST_PROCESSING", "QC", "COMPLETED"];

/**
 * Label data for every tube, computed from the post-processing record (never typed): OD, nmol and,
 * for liquid oligo, volume and concentration per tube. Every print is recorded; a reprint needs a reason.
 */
export async function printLabels(tx: Tx, actor: AuthzActor, input: unknown) {
  const data = parseInput(
    z.object({
      sequence_ids: z.array(z.string().uuid()).min(1).max(200),
      reason: z.string().trim().max(500).optional().nullable(),
      // preview: what the labels will look like, at any stage — nothing is recorded, values not measured yet stay empty
      preview: z.boolean().default(false),
    }),
    input
  );
  await recalcSequencesForLabels(tx, actor, data.sequence_ids, await loadCatalog(tx));
  const rows = (
    await tx.query(
      `SELECT s.id, s.code, s.name, s.org_unit_id, s.status, s.normalized_sequence, s.base_count, s.mw::float AS mw, s.tm::float AS tm, s.gc_percent::float AS gc_percent, s.scale_code, s.purification, s.format,
              s.modifications, o.code AS order_code, o.customer_label, sc.label AS scale_label,
              -- a pooled member (customer tube) takes its aliquot of the pool master's measurement
              coalesce(pp.od_total, pa.od)::float AS od_total, coalesce(pp.nmol, pa.nmol)::float AS nmol, coalesce(pp.ug, pa.ug)::float AS ug,
              coalesce(pp.tube_count, pa.tube_count) AS tube_count, coalesce(pp.target_conc_um, mpp.target_conc_um)::float AS conc_um,
              coalesce(pp.resuspend_volume_ul, pa.volume_ul)::float AS volume_ul, coalesce(pp.mfg_date, mpp.mfg_date)::text AS mfg_date, CASE WHEN s.status = 'POOLED' THEN m.status ELSE s.status END AS eff_status,
              EXISTS (SELECT 1 FROM oligo.label_print lp WHERE lp.sequence_id = s.id) AS printed
         FROM oligo.oligo_sequence s JOIN oligo.scale sc ON sc.code = s.scale_code
         LEFT JOIN oligo.oligo_order o ON o.id = s.order_id
         LEFT JOIN oligo.post_process pp ON pp.sequence_id = s.id AND pp.status <> 'VOID'
         LEFT JOIN oligo.oligo_pool pl ON pl.id = s.pool_id AND s.status = 'POOLED'
         LEFT JOIN oligo.oligo_sequence m ON m.id = pl.master_sequence_id
         LEFT JOIN oligo.post_process mpp ON mpp.sequence_id = m.id AND mpp.status <> 'VOID'
         LEFT JOIN oligo.pool_aliquot pa ON pa.master_post_process_id = mpp.id AND pa.sequence_id = s.id
        WHERE s.id = ANY($1::uuid[]) ORDER BY s.code`,
      [data.sequence_ids]
    )
  ).rows;
  if (rows.length !== new Set(data.sequence_ids).size) throw notFound("trình tự");
  const labels = [];
  for (const r of rows) {
    if (data.preview) {
      await authorize(tx, actor, "oligo.view", r.org_unit_id);
      const tubes = r.tube_count ?? 1;
      for (let i = 1; i <= tubes; i++) {
        labels.push({
          sequence_id: r.id, code: r.code, name: r.name, order_code: r.order_code, customer: r.customer_label, sequence: r.normalized_sequence, bases: r.base_count,
          mw: r.mw, tm: r.tm, scale: r.scale_label, purification: r.purification, format: r.format, modifications: r.modifications, tube: `${i}/${tubes}`,
          od: r.od_total == null ? null : pyRound(r.od_total / tubes, 2), nmol: r.nmol == null ? null : pyRound(r.nmol / tubes, 2),
          volume_ul: r.format === "LIQUID" && r.volume_ul ? pyRound(r.volume_ul / tubes, 1) : null, conc_um: r.format === "LIQUID" ? r.conc_um : null,
          released: r.eff_status === "COMPLETED", date: r.mfg_date || vnToday(), gc: r.gc_percent, preview: true,
          printable: LABEL_STATUSES.includes(r.eff_status) && r.od_total != null, printed: r.printed,
        });
      }
      continue;
    }
    await authorize(tx, actor, "oligo.delivery.manage", r.org_unit_id);
    if (r.status === "POOLED" && r.od_total == null) throw invalid(`${r.code} nằm trong mẻ gộp: chia ống cho trình tự gộp trước khi in nhãn.`, undefined, "ALIQUOT_MISSING");
    if (!LABEL_STATUSES.includes(r.eff_status) || r.od_total == null) throw invalid(`${r.code}: chỉ in nhãn khi đã đo OD ở hậu tổng hợp.`);
    if (r.printed && !data.reason) throw invalid(`${r.code} đã in nhãn. In lại cần ghi lý do.`, undefined, "REPRINT_REASON");
    await tx.query("INSERT INTO oligo.label_print (sequence_id, labels, reprint, reason, printed_by) VALUES ($1, $2, $3, $4, $5)", [
      r.id, r.tube_count, r.printed, r.printed ? data.reason : null, actor.userId,
    ]);
    await writeAudit(tx, actor, { entityType: "oligo_sequence", entityId: r.id, action: r.printed ? "reprint_labels" : "print_labels", changes: { labels: [null, r.tube_count] }, reason: data.reason ?? null });
    for (let i = 1; i <= r.tube_count; i++) {
      labels.push({
        sequence_id: r.id, code: r.code, name: r.name, order_code: r.order_code, customer: r.customer_label, sequence: r.normalized_sequence, bases: r.base_count,
        mw: r.mw, tm: r.tm, scale: r.scale_label, purification: r.purification, format: r.format, modifications: r.modifications,
        tube: `${i}/${r.tube_count}`, od: pyRound(r.od_total / r.tube_count, 2), nmol: pyRound(r.nmol / r.tube_count, 2),
        volume_ul: r.format === "LIQUID" && r.volume_ul ? pyRound(r.volume_ul / r.tube_count, 1) : null, conc_um: r.format === "LIQUID" ? r.conc_um : null,
        released: r.eff_status === "COMPLETED", date: r.mfg_date || vnToday(), gc: r.gc_percent,
      });
    }
  }
  return labels;
}

// ---- delivery ----

/** Completed sequences of an order not yet delivered (pool members once their pool master passed QC). */
const lettersOnly = (v: unknown) => String(v ?? "").replace(/[^A-Za-z]/g, "").toUpperCase();

/**
 * Chọn trình tự Oligo ứng với một dòng PO Kinh doanh: ưu tiên chuỗi base nằm trong mô tả dòng, rồi tên trình tự
 * dạng `[TÊN]`; nếu chỉ có một trình tự thì dùng luôn. Cùng quy tắc với `OLIGO_LINE_SEQUENCE_SQL` (PGH).
 */
export function matchSequenceForLine<T extends { code: string; name: string; normalized_sequence: string }>(
  lineTexts: unknown[],
  seqs: T[]
): T | null {
  const text = lineTexts.map((v) => String(v ?? "")).join(" ");
  const letters = lettersOnly(text);
  const bySeq = seqs
    .filter((s) => lettersOnly(s.normalized_sequence).length >= 8 && letters.includes(lettersOnly(s.normalized_sequence)))
    .sort((a, b) => a.code.localeCompare(b.code))[0];
  if (bySeq) return bySeq;
  const upper = text.toUpperCase();
  const byName = seqs.filter((s) => upper.includes(`[${String(s.name).toUpperCase()}]`)).sort((a, b) => a.code.localeCompare(b.code))[0];
  if (byName) return byName;
  return seqs.length === 1 ? seqs[0] : null;
}

async function deliverable(tx: Tx, orderId: string) {
  return (
    await tx.query(
      `SELECT s.id, s.code, s.name, s.status, s.version, s.base_count, s.scale_code, s.purification,
              coalesce(pp.tube_count, pa.tube_count, mpp.tube_count, 1) AS tube_count,
              coalesce(pp.od_total, mpp.od_total)::float AS od_total,
              (pp.id IS NOT NULL OR mpp.id IS NOT NULL) AS has_post_process,
              EXISTS (SELECT 1 FROM oligo.label_print lp WHERE lp.sequence_id IN (s.id, m.id)) AS labelled
         FROM oligo.oligo_sequence s
         LEFT JOIN oligo.oligo_pool p ON p.id = s.pool_id AND s.status = 'POOLED'
         LEFT JOIN oligo.oligo_sequence m ON m.id = p.master_sequence_id
         LEFT JOIN oligo.post_process pp ON pp.sequence_id = s.id AND pp.status = 'SUBMITTED'
         LEFT JOIN oligo.post_process mpp ON mpp.sequence_id = m.id AND mpp.status = 'SUBMITTED'
         LEFT JOIN oligo.pool_aliquot pa ON pa.master_post_process_id = mpp.id AND pa.sequence_id = s.id
        WHERE s.order_id = $1 AND (s.status = 'COMPLETED' OR (s.status = 'POOLED' AND m.status = 'COMPLETED'))
          AND COALESCE(s.relation, '') <> 'FRAGMENT'
          AND NOT EXISTS (SELECT 1 FROM oligo.delivery_item di WHERE di.sequence_id = s.id)
        ORDER BY s.line_no, s.code`,
      [orderId]
    )
  ).rows;
}

export async function deliveryOptions(tx: Tx, actor: AuthzActor, orderId: string) {
  const o = (await tx.query("SELECT * FROM oligo.oligo_order WHERE id = $1", [orderId])).rows[0];
  if (!o) throw notFound("đơn Oligo");
  await authorize(tx, actor, "oligo.delivery.manage", o.org_unit_id);
  const lines = o.internal_order_id
    ? (
        await tx.query(
          `SELECT l.id, l.line_no, l.kd_item_code, l.kd_item_name, l.kd_unit, l.qty::float AS qty, l.qty_delivered::float AS qty_delivered
             FROM intake.internal_order_line l WHERE l.order_id = $1 ORDER BY l.line_no`,
          [o.internal_order_id]
        )
      ).rows
    : [];
  const internal = o.internal_order_id ? (await tx.query("SELECT code, kd_po_code, kd_so_code, ship_to, ship_mode, status FROM intake.internal_order WHERE id = $1", [o.internal_order_id])).rows[0] : null;
  const deliveries = (
    await tx.query(
      `SELECT d.id, d.code, d.recipient, d.created_at, s.status AS shipment_status, (SELECT count(*)::int FROM oligo.delivery_item i WHERE i.delivery_id = d.id) AS sequences
         FROM oligo.delivery d LEFT JOIN intake.shipment s ON s.id = d.shipment_id WHERE d.order_id = $1 ORDER BY d.created_at`,
      [orderId]
    )
  ).rows;
  const warehouses = (
    await tx.query(
      `SELECT id, code, name
         FROM master.warehouse
        WHERE status = 'ACTIVE'
        ORDER BY CASE WHEN code IN ('KHO-KIT', 'KHO-PHA-CHE', 'KHO-NVL', 'KHO-RD') THEN 0 ELSE 1 END, code`
    )
  ).rows;
  return {
    order: { id: o.id, code: o.code, customer_label: o.customer_label },
    internal_order: internal && { ...internal, dept_order: isDeptInternalOrder(internal) },
    lines,
    warehouses,
    sequences: await deliverable(tx, orderId),
    deliveries,
  };
}

const DEPT_DELIVERABLE = ["ACCEPTED", "IN_PRODUCTION", "READY", "PARTIALLY_DELIVERED"];

/**
 * Đơn nội bộ của phòng ban: số lượng dòng đặt không nhất thiết bằng số trình tự (thường 1 dòng chung "OLIGO"),
 * nên khi mọi đơn Oligo của đơn nội bộ đã giao hết thì tính các dòng là đã giao đủ, gắn vào phiếu giao cuối.
 */
async function settleDeptOrder(tx: Tx, actor: AuthzActor, internalOrderId: string, shipmentId: string) {
  const open = await tx.query("SELECT 1 FROM oligo.oligo_order WHERE internal_order_id = $1 AND status NOT IN ('DELIVERED', 'CANCELLED') LIMIT 1", [internalOrderId]);
  if (open.rowCount) return;
  await tx.query(
    `INSERT INTO intake.shipment_line (shipment_id, order_line_id, item_id, qty)
     SELECT $2, l.id, l.item_id, l.qty - l.qty_delivered FROM intake.internal_order_line l
      WHERE l.order_id = $1 AND l.qty > l.qty_delivered ORDER BY l.line_no`,
    [internalOrderId, shipmentId]
  );
  await tx.query("UPDATE intake.internal_order_line SET qty_delivered = qty WHERE order_id = $1 AND qty > qty_delivered", [internalOrderId]);
  await syncOrderStatus(tx, actor, internalOrderId);
}

const deliverySchema = z.object({
  order_id: z.string().uuid(),
  sequence_ids: z.array(z.string().uuid()).min(1, "chọn ít nhất một trình tự").max(500),
  delivery_mode: z.enum(["TO_KD", "TO_WAREHOUSE", "INTERNAL_HANDOVER", "TO_SUPPLY"]).optional(),
  warehouse_id: z.string().uuid().optional().nullable(),
  lines: z.array(z.object({ order_line_id: z.string().uuid(), qty: z.coerce.number().positive("số lượng phải lớn hơn 0") })).max(50).default([]),
  recipient: z.string().trim().max(200).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
});

/**
 * Delivers labelled, QC-passed sequences:
 * - Mode 1 (`TO_WAREHOUSE`): Synthesized Oligo for Kit production / R&D -> automatically creates `master.item` (if needed),
 *   released `inv.lot` (`LOT-<seq_code>`) and posts a `RECEIPT` stock document into the chosen warehouse.
 * - Mode 2 (`TO_KD`): Synthesized Oligo for commercial customer -> creates shipment to Kinh doanh (`intake.shipment`).
 * - Mode 3 (`INTERNAL_HANDOVER`): Direct handover to a named recipient.
 * - Mode 4 (`TO_SUPPLY`, mặc định cho đơn phòng ban): phiếu nhập Kho Tổng chờ Cung ứng nhập, rồi QC, rồi cấp phát
 *   sang phòng đề nghị (`purchase/internalSupply.ts`).
 * An order placed by a department (`isDeptInternalOrder`) uses modes 1 / 3: Kinh doanh has no PO for it, so a shipment
 * is recorded for the printed delivery note and the internal order's status, without any message to Kinh doanh.
 */
export async function createDelivery(tx: Tx, actor: AuthzActor, input: unknown) {
  const data = parseInput(deliverySchema, input);
  const o = (await tx.query("SELECT * FROM oligo.oligo_order WHERE id = $1 FOR UPDATE", [data.order_id])).rows[0];
  if (!o) throw notFound("đơn Oligo");
  await authorize(tx, actor, "oligo.delivery.manage", o.org_unit_id);
  const ids = [...new Set(data.sequence_ids)];
  await tx.query("SELECT 1 FROM oligo.oligo_sequence WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE", [ids]);
  const ready = new Map((await deliverable(tx, o.id)).map((s) => [s.id, s]));
  const picked = ids.map((id) => ready.get(id));
  if (picked.some((s) => !s)) throw invalid("Có trình tự không thuộc đơn, chưa đạt QC hoặc đã giao. Tải lại trang.", undefined, "NOT_DELIVERABLE");
  const unlabelled = picked.filter((s) => !s!.labelled).map((s) => s!.code);
  if (unlabelled.length) throw invalid(`Chưa in nhãn ống: ${unlabelled.join(", ")}.`, undefined, "NOT_LABELLED");
  const noOd = picked.filter((s) => s!.has_post_process && !(Number(s!.od_total) > 0)).map((s) => s!.code);
  if (noOd.length) throw invalid(`Trình tự chưa có kết quả đo OD260 (> 0) hợp lệ: ${noOd.join(", ")}.`, undefined, "OD_REQUIRED");

  const code = await nextNumber(tx, "DELIVERY_NOTE");
  let shipmentId: string | null = null;
  let recipientLabel: string | null = data.recipient || null;
  let deptShipment: any = null;
  const ioHead = o.internal_order_id
    ? (await tx.query("SELECT * FROM intake.internal_order WHERE id = $1 FOR UPDATE", [o.internal_order_id])).rows[0]
    : null;
  const deptOrder = isDeptInternalOrder(ioHead);

  const mode =
    data.delivery_mode ??
    (data.warehouse_id ? "TO_WAREHOUSE" : deptOrder ? "TO_SUPPLY" : o.internal_order_id ? "TO_KD" : "INTERNAL_HANDOVER");
  if (mode === "TO_SUPPLY" && !deptOrder) throw invalid("Chỉ đơn do phòng ban đề nghị (PR) mới giao về Cung ứng.");

  if (mode === "TO_KD" && deptOrder) {
    throw invalid("Đơn do phòng ban đặt nội bộ: chọn Bàn giao phòng ban hoặc Nhập kho, không giao về Kinh doanh.");
  }
  if (mode === "INTERNAL_HANDOVER" && ioHead && !deptOrder) {
    throw invalid("Đơn của Kinh doanh phải giao qua Kinh doanh.");
  }

  if (mode === "TO_WAREHOUSE") {
    if (!data.warehouse_id) throw invalid("Vui lòng chọn Kho nhận để nhập kho các trình tự Oligo.");
    const wh = (await tx.query("SELECT id, code, name FROM master.warehouse WHERE id = $1", [data.warehouse_id])).rows[0];
    if (!wh) throw notFound("kho nhận Oligo");

    let loc = (
      await tx.query(
        "SELECT id, code FROM master.location WHERE warehouse_id = $1 AND status = 'ACTIVE' AND is_quarantine = false ORDER BY code LIMIT 1",
        [wh.id]
      )
    ).rows[0];
    if (!loc) {
      loc = (
        await tx.query(
          "SELECT id, code FROM master.location WHERE warehouse_id = $1 AND status = 'ACTIVE' ORDER BY code LIMIT 1",
          [wh.id]
        )
      ).rows[0];
    }
    if (!loc) throw invalid(`Kho ${wh.code} chưa có vị trí lưu trữ (location) hoạt động.`);

    const mfgDate = vnToday();
    const expiryDate = addDays(mfgDate, 365);
    const receiptLines: { item_id: string; lot_id: string; to_location_id: string; qty: number; uom: string }[] = [];

    for (const s of picked) {
      const seq = s!;
      // Match existing item by item_id or code only (never by lower(name))
      const itemCodeCandidate = `OLI-${seq.code}`.toUpperCase();
      let item = (
        await tx.query(
          `SELECT id, code, name, base_uom
             FROM master.item
            WHERE ($1::uuid IS NOT NULL AND id = $1)
               OR lower(code) = lower($2)
               OR lower(code) = lower($3)
            ORDER BY CASE WHEN ($1::uuid IS NOT NULL AND id = $1) THEN 0 WHEN lower(code) = lower($2) THEN 1 ELSE 2 END
            LIMIT 1`,
          [(seq as any).item_id ?? null, itemCodeCandidate, seq.code]
        )
      ).rows[0];

      if (!item) {
        item = (
          await tx.query(
            `INSERT INTO master.item
               (code, name, item_type, base_uom, tracking, shelf_life_days, storage_temp, receipt_qc_required, status, created_by, updated_by)
             VALUES ($1, $2, 'SEMI_FINISHED', 'tube', 'LOT', 365, '-20°C', false, 'ACTIVE', $3, $3)
             ON CONFLICT (code) DO UPDATE SET updated_at = now()
             RETURNING id, code, name, base_uom`,
            [
              itemCodeCandidate,
              `${seq.name} (${seq.scale_code} · ${seq.purification})`,
              actor.userId,
            ]
          )
        ).rows[0];
      }

      const desiredLotCode = `LOT-${seq.code}`;
      const existingLot = (
        await tx.query("SELECT id, code, status FROM inv.lot WHERE lower(code) = lower($1) LIMIT 1", [desiredLotCode])
      ).rows[0];

      let lotId: string;
      if (existingLot) {
        if (existingLot.status === "REJECTED" || existingLot.status === "ON_HOLD") {
          throw invalid(`Lô ${existingLot.code} đang ở trạng thái ${existingLot.status}, không được phép tự động ghi đè thành RELEASED.`);
        }
        lotId = existingLot.id;
        if (existingLot.status !== "RELEASED") {
          await tx.query(
            "UPDATE inv.lot SET status = 'RELEASED', updated_at = now() WHERE id = $1 AND status NOT IN ('REJECTED', 'ON_HOLD')",
            [lotId]
          );
        }
      } else {
        const createdLot = await createLot(tx, actor, {
          item_id: item.id,
          origin: "SYNTHESIS",
          code: desiredLotCode,
          mfg_date: mfgDate,
          expiry_date: expiryDate,
          origin_entity_type: "OLIGO_SEQUENCE",
          origin_entity_id: seq.id,
        });
        lotId = createdLot.id;
        await tx.query(
          "UPDATE inv.lot SET status = 'RELEASED', updated_at = now() WHERE id = $1 AND status NOT IN ('REJECTED', 'ON_HOLD')",
          [lotId]
        );
      }

      receiptLines.push({
        item_id: item.id,
        lot_id: lotId,
        to_location_id: loc.id,
        qty: Math.max(1, Number(seq.tube_count || 1)),
        uom: item.base_uom || "tube",
      });
    }

    const rcpt = await createStockDocument(
      tx,
      actor,
      {
        doc_type: "RECEIPT",
        warehouse_id: wh.id,
        reason_code: "PRODUCTION_OUTPUT",
        ref_entity_type: "OLIGO_ORDER",
        ref_entity_id: o.id,
        notes: data.notes
          ? `Nhập kho Oligo từ đơn ${o.code}: ${data.notes}`
          : `Nhập kho Oligo đã đạt QC từ đơn ${o.code} (${picked.length} trình tự)`,
        lines: receiptLines,
      },
      { trusted: true }
    );
    await runTransition(
      tx,
      stockDocumentMachine,
      actor,
      { id: rcpt.id, action: "post", expectedVersion: rcpt.version },
      { trusted: true }
    );

    recipientLabel = `Nhập kho ${wh.code} (${wh.name}) · Phiếu ${rcpt.code}`;
  } else if (mode === "TO_KD" && o.internal_order_id) {
    await authorize(tx, actor, "intake.shipment.post", o.org_unit_id);
    const io = (await tx.query("SELECT * FROM intake.internal_order WHERE id = $1 FOR UPDATE", [o.internal_order_id])).rows[0];
    if (!["ACCEPTED", "IN_PRODUCTION", "READY", "PARTIALLY_DELIVERED"].includes(io.status)) throw invalid(`Đơn nội bộ ${io.code} không ở trạng thái giao được.`);
    if (!data.lines.length) throw invalid("Chọn dòng PO Kinh doanh và số lượng tính cho lần giao này.");
    const shipment = (
      await tx.query("INSERT INTO intake.shipment (code, order_id, kind, ship_mode, notes, created_by, updated_by) VALUES ($1, $2, 'OLIGO', $3, $4, $5, $5) RETURNING id", [
        code, io.id, io.ship_mode, data.notes ?? null, actor.userId,
      ])
    ).rows[0];
    shipmentId = shipment.id;
    const eventLines = [];
    const seqRows = (
      await tx.query("SELECT id, code, name, normalized_sequence FROM oligo.oligo_sequence WHERE id = ANY($1::uuid[])", [ids])
    ).rows as { id: string; code: string; name: string; normalized_sequence: string }[];
    for (const [i, l] of data.lines.entries()) {
      const ol = (await tx.query("SELECT * FROM intake.internal_order_line WHERE id = $1 AND order_id = $2 FOR UPDATE", [l.order_line_id, io.id])).rows[0];
      if (!ol) throw invalid(`Dòng ${i + 1}: không thuộc đơn nội bộ ${io.code}.`);
      if (Number(ol.qty_delivered) + l.qty > Number(ol.qty) + 1e-9) {
        throw invalid(`Dòng ${i + 1} (${ol.kd_item_code}): giao vượt số lượng đặt (đặt ${Number(ol.qty)}, đã giao ${Number(ol.qty_delivered)}).`, undefined, "OVER_DELIVERY");
      }
      await tx.query("UPDATE intake.internal_order_line SET qty_delivered = qty_delivered + $2 WHERE id = $1", [ol.id, l.qty]);
      // Số Lô trên PGH Oligo = mã trình tự của dòng (khớp theo chuỗi base / tên trình tự trên dòng PO)
      const lineSeq = matchSequenceForLine([ol.kd_item_name, ol.specification, ol.line_notes], seqRows);
      const traceLot = (
        await tx.query(
          `SELECT id, code, mfg_date, expiry_date
             FROM inv.lot
            WHERE (origin_entity_type = 'OLIGO_SEQUENCE' AND origin_entity_id = ANY($1::uuid[]))
               OR ($2::uuid IS NOT NULL AND item_id = $2 AND status = 'RELEASED')
            ORDER BY CASE WHEN origin_entity_type = 'OLIGO_SEQUENCE' THEN 0 ELSE 1 END, created_at DESC
            LIMIT 1`,
          [lineSeq ? [lineSeq.id] : ids, ol.item_id ?? null]
        )
      ).rows[0];
      await tx.query(
        "INSERT INTO intake.shipment_line (shipment_id, order_line_id, item_id, lot_id, qty) VALUES ($1, $2, $3, $4, $5)",
        [shipment.id, ol.id, ol.item_id, traceLot?.id ?? null, l.qty]
      );
      eventLines.push({
        line_index: ol.kd_line_index, product_code: ol.kd_item_code, product_name: ol.kd_item_name, unit: ol.kd_unit, quantity: l.qty,
        unit_price: Number(ol.transfer_price), lot_number: traceLot?.code ?? lineSeq?.code ?? o.code, expiry_date: traceLot?.expiry_date ?? null, manufacture_date: traceLot?.mfg_date ?? vnToday(),
      });
    }
    await syncOrderStatus(tx, actor, io.id);
    await enqueueEvent(
      tx,
      "FactoryShipmentPosted",
      {
        shipment_id: shipment.id, shipment_code: code, kd_po_code: io.kd_po_code, ship_mode: io.ship_mode, ship_to: io.ship_to, lines: eventLines,
        oligo_sequences: picked.map((s) => ({ code: s!.code, name: s!.name, bases: s!.base_count, scale: s!.scale_code, purification: s!.purification, tubes: s!.tube_count })),
      },
      "KD"
    );
  } else if (mode === "TO_SUPPLY") {
    const staged = await stageOligoForSupply(tx, actor, {
      order: o,
      internalOrder: ioHead,
      sequences: picked.map((s) => s!),
      notes: data.notes,
    });
    recipientLabel = `Chờ Cung ứng nhập Kho Tổng · Phiếu ${staged.code}`;
  } else if (!recipientLabel) {
    throw invalid("Vui lòng nhập người / bộ phận nhận (hoặc chọn chế độ Nhập kho / Giao Kinh doanh).");
  }

  if (deptOrder && mode !== "TO_KD" && DEPT_DELIVERABLE.includes(ioHead.status)) {
    deptShipment = (
      await tx.query(
        `INSERT INTO intake.shipment (code, order_id, kind, ship_mode, status, notes, created_by, updated_by)
         VALUES ($1, $2, 'OLIGO', 'TO_KD', 'ACKNOWLEDGED', $3, $4, $4) RETURNING id`,
        [code, ioHead.id, data.notes ?? null, actor.userId]
      )
    ).rows[0];
    shipmentId = deptShipment.id;
  }

  const d = (
    await tx.query("INSERT INTO oligo.delivery (code, order_id, shipment_id, recipient, notes, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *", [
      code, o.id, shipmentId, shipmentId && !deptShipment ? null : recipientLabel, data.notes ?? null, actor.userId,
    ])
  ).rows[0];
  for (const s of picked) {
    await tx.query("INSERT INTO oligo.delivery_item (delivery_id, sequence_id, tube_count) VALUES ($1, $2, $3)", [d.id, s!.id, s!.tube_count]);
    await move(tx, actor, s!, "deliver");
  }
  await recomputeOrdersOf(tx, actor, ids);
  if (deptShipment) await settleDeptOrder(tx, actor, ioHead.id, deptShipment.id);
  await writeAudit(tx, actor, { entityType: "oligo_delivery", entityId: d.id, action: "create", changes: { code: [null, code], sequences: [null, picked.length] } });
  return d;
}

/** Orders with sequences waiting for labels or delivery, for the delivery screen. */
export async function listDeliveryQueue(tx: Tx, actor: AuthzActor) {
  const units = await visibleOligoUnits(tx, actor);
  if (units !== "ALL" && !units.length) return [];
  return (
    await tx.query(
      `SELECT o.id, o.code, o.customer_label, o.due_date, o.status, io.kd_po_code,
              count(*) FILTER (WHERE s.status = 'COMPLETED' OR (s.status = 'POOLED' AND m.status = 'COMPLETED'))::int AS ready,
              count(*) FILTER (WHERE s.status = 'DELIVERED')::int AS delivered,
              count(*) FILTER (WHERE s.status NOT IN ('CANCELLED', 'SPLIT'))::int AS total
         FROM oligo.oligo_order o LEFT JOIN intake.internal_order io ON io.id = o.internal_order_id
         JOIN oligo.oligo_sequence s ON s.order_id = o.id
         LEFT JOIN oligo.oligo_pool p ON p.id = s.pool_id AND s.status = 'POOLED'
         LEFT JOIN oligo.oligo_sequence m ON m.id = p.master_sequence_id
        WHERE o.status IN ('IN_PROGRESS', 'COMPLETED') AND ($1::uuid[] IS NULL OR o.org_unit_id = ANY($1::uuid[]))
        GROUP BY o.id, io.kd_po_code
       HAVING count(*) FILTER (WHERE s.status = 'COMPLETED' OR (s.status = 'POOLED' AND m.status = 'COMPLETED')) > 0
        ORDER BY o.due_date NULLS LAST, o.code`,
      [units === "ALL" ? null : units]
    )
  ).rows;
}

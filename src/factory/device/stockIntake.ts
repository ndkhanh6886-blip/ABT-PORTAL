import { z } from "zod/v3";
import type { Tx } from "../core/db";
import { writeAudit } from "../core/audit";
import { authorizeAnywhere, hasFactoryPermission, type AuthzActor } from "../core/authz";
import { forbidden, invalid, notFound } from "../core/errors";
import { parseInput } from "../core/records";
import { runTransition } from "../core/stateMachine";
import { createStockDocument, stockDocumentMachine } from "../inv/documents";
import { createLot } from "../inv/lots";
import "./permissions";

const SOURCE = "DEVICE_INTAKE";

const intakeSchema = z
  .object({
    /** EXISTING: máy tồn sẵn, đã kiểm tra đạt → vào kho dùng ngay. RETURN: khách trả về → biệt trữ chờ QC. */
    kind: z.enum(["EXISTING", "RETURN"]),
    model_id: z.string().uuid("chọn model thiết bị"),
    serials: z.array(z.string().trim().min(2, "số serial quá ngắn").max(50)).min(1, "nhập ít nhất một số serial").max(100),
    customer_name: z.string().trim().max(250).optional().nullable(),
    notes: z.string().trim().min(5, "ghi rõ lý do / kết quả kiểm tra").max(1500),
    checked: z.boolean().optional(),
  })
  .superRefine((d, ctx) => {
    if (d.kind === "RETURN" && !d.customer_name) ctx.addIssue({ code: "custom", path: ["customer_name"], message: "nhập khách hàng trả máy" });
    if (d.kind === "EXISTING" && !d.checked) ctx.addIssue({ code: "custom", path: ["checked"], message: "xác nhận máy đã được kiểm tra đạt" });
  });

/** The department's device warehouse, with the shelf (released goods) or the quarantine location. */
async function deviceLocation(tx: Tx, actor: AuthzActor, orgUnitId: string, quarantine: boolean): Promise<{ warehouse_id: string; location_id: string }> {
  const wh = (
    await tx.query(
      `SELECT id FROM master.warehouse WHERE status = 'ACTIVE' AND (code = 'KHO-DEVICE' OR purpose IN ('DEVICE', 'DEVICE_PARTS'))
        ORDER BY (owner_org_unit_id = $1) DESC, (code = 'KHO-DEVICE') DESC, code LIMIT 1`,
      [orgUnitId]
    )
  ).rows[0];
  if (!wh) throw invalid("Chưa có kho thiết bị (KHO-DEVICE) đang hoạt động.");
  let loc = (
    await tx.query("SELECT id FROM master.location WHERE warehouse_id = $1 AND is_quarantine = $2 AND status = 'ACTIVE' ORDER BY code LIMIT 1", [wh.id, quarantine])
  ).rows[0];
  if (!loc) {
    loc = (
      await tx.query(
        `INSERT INTO master.location (warehouse_id, code, name, temperature_condition, is_quarantine, status, created_by, updated_by)
         VALUES ($1, $2, $3, 'RT', $4, 'ACTIVE', $5, $5) ON CONFLICT DO NOTHING RETURNING id`,
        [wh.id, quarantine ? "BT" : "A1", quarantine ? "Khu biệt trữ chờ QC" : "Vị trí chính", quarantine, actor.userId]
      )
    ).rows[0];
  }
  if (!loc) throw invalid(`Kho thiết bị chưa có vị trí ${quarantine ? "biệt trữ" : "thường"} đang hoạt động.`);
  return { warehouse_id: wh.id, location_id: loc.id };
}

/**
 * Brings into stock machines that no assembly order of the portal produced: those already in the workshop, or returned
 * by a customer. One lot per serial. A returned machine keeps its history: when its serial was already a lot, it comes
 * back as a new lot "<serial>-TV<n>", so the QC passed before it left never releases it again.
 */
export async function intakeDevices(tx: Tx, actor: AuthzActor, input: unknown) {
  const d = parseInput(intakeSchema, input);
  const model = (await tx.query("SELECT id, code, name, item_id, org_unit_id FROM device.device_model WHERE id = $1", [d.model_id])).rows[0];
  if (!model) throw notFound("model thiết bị");
  const allowed =
    (await hasFactoryPermission(tx, actor, "device.order.manage", model.org_unit_id)) ||
    (d.kind === "RETURN" && (await hasFactoryPermission(tx, actor, "device.service.manage", model.org_unit_id)));
  if (!allowed) throw forbidden("Bạn không có quyền nhập kho thiết bị.");

  const item = (
    await tx.query(
      `SELECT id, code, base_uom, tracking FROM master.item
        WHERE status = 'ACTIVE' AND (id = $1 OR upper(code) = upper($2) OR upper(coalesce(kd_item_code, '')) = upper($2))
        ORDER BY (id = $1) DESC NULLS LAST, (upper(code) = upper($2)) DESC LIMIT 1 FOR UPDATE`,
      [model.item_id, model.code]
    )
  ).rows[0];
  if (!item) throw invalid(`Model ${model.code} chưa có mã trong danh mục vật tư của Kho Nhà Máy.`);
  if (item.tracking === "NONE") throw invalid(`Mã ${item.code} không quản lý theo lô / serial.`);

  const serials = d.serials.map((s) => s.toUpperCase());
  const dup = serials.find((s, i) => serials.indexOf(s) !== i);
  if (dup) throw invalid(`Số serial ${dup} bị nhập hai lần.`);

  const place = await deviceLocation(tx, actor, model.org_unit_id, d.kind === "RETURN");
  const lots: { id: string; code: string }[] = [];
  for (const serial of serials) {
    const unit = (await tx.query("SELECT id, model_id, status FROM device.device_unit WHERE upper(serial_no) = $1", [serial])).rows[0];
    if (unit && unit.model_id !== model.id) throw invalid(`Serial ${serial} thuộc model khác.`);
    if (unit && ["IN_ASSEMBLY", "BURN_IN", "FQC"].includes(unit.status)) throw invalid(`Serial ${serial} đang lắp ráp / kiểm tra theo lệnh sản xuất, chưa xuất xưởng.`);
    // every lot this machine has been: its serial, then each return
    const past = (
      await tx.query(
        `SELECT l.id, coalesce((SELECT sum(b.qty_on_hand) FROM inv.stock_balance b WHERE b.lot_id = l.id), 0)::float AS on_hand
           FROM inv.lot l WHERE l.item_id = $1 AND (upper(l.code) = $2 OR (l.origin = 'RETURN' AND upper(l.mfr_lot_no) = $2))`,
        [item.id, serial]
      )
    ).rows;
    if (past.some((l) => l.on_hand > 0)) throw invalid(`Serial ${serial} đang có trong kho, không nhập trùng.`, undefined, "SERIAL_IN_STOCK");
    if (d.kind === "EXISTING" && (unit || past.length)) {
      throw invalid(`Serial ${serial} đã từng sản xuất / nhập kho trên portal. Nếu khách trả lại thì chọn "Khách trả về".`, undefined, "SERIAL_KNOWN");
    }
    const lot = await createLot(tx, actor, {
      item_id: item.id,
      origin: d.kind === "RETURN" ? "RETURN" : "OPENING",
      code: past.length ? `${serial}-TV${past.length}` : serial,
      mfr_lot_no: serial,
      ...(unit ? { origin_entity_type: "DEVICE_UNIT", origin_entity_id: unit.id } : {}),
    });
    if (d.kind === "EXISTING") {
      await tx.query("UPDATE inv.lot SET status = 'RELEASED', version = version + 1, updated_at = now(), updated_by = $2 WHERE id = $1", [lot.id, actor.userId]);
      await writeAudit(tx, actor, { entityType: "lot", entityId: lot.id, action: "release_device_intake", changes: { status: ["QUARANTINE", "RELEASED"] }, reason: d.notes });
    }
    lots.push({ id: lot.id, code: lot.code });
  }

  const doc = await createStockDocument(
    tx,
    actor,
    {
      doc_type: d.kind === "RETURN" ? "RETURN" : "RECEIPT",
      reason_code: d.kind === "RETURN" ? "CUSTOMER_RETURN" : "INITIAL_BALANCE",
      warehouse_id: place.warehouse_id,
      source_entity_type: SOURCE,
      notes: `${d.kind === "RETURN" ? `Khách trả về: ${d.customer_name}` : "Thiết bị tồn sẵn"} · ${model.code} · ${d.notes}`,
      lines: lots.map((l) => ({ item_id: item.id, lot_id: l.id, to_location_id: place.location_id, qty: 1, uom: item.base_uom })),
    },
    { trusted: true }
  );
  await runTransition(tx, stockDocumentMachine, actor, { id: doc.id, action: "post", expectedVersion: doc.version }, { trusted: true });
  return { code: doc.code, lots: lots.map((l) => l.code), kind: d.kind };
}

/** Machines brought in this way, newest first. */
export async function listDeviceIntakes(tx: Tx, actor: AuthzActor) {
  await authorizeAnywhere(tx, actor, "device.view");
  return (
    await tx.query(
      `SELECT dl.id, d.code AS doc_code, d.doc_type, d.notes, d.posted_at, p.display_name AS posted_by_name,
              i.code AS item_code, i.name AS item_name, l.code AS lot_code, l.status AS lot_status,
              coalesce((SELECT sum(b.qty_on_hand) FROM inv.stock_balance b WHERE b.lot_id = l.id), 0)::float AS on_hand
         FROM inv.stock_document d
         JOIN inv.stock_document_line dl ON dl.document_id = d.id
         JOIN master.item i ON i.id = dl.item_id
         JOIN inv.lot l ON l.id = dl.lot_id
         LEFT JOIN core.user_profile p ON p.user_id = d.posted_by
        WHERE d.source_entity_type = $1 AND d.status = 'POSTED'
        ORDER BY d.posted_at DESC, dl.line_no LIMIT 300`,
      [SOURCE]
    )
  ).rows;
}

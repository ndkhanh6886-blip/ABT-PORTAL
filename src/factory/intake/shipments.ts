import { z } from "zod/v3";
import type { Tx } from "../core/db";
import { writeAudit } from "../core/audit";
import { saveAttachment } from "../core/files";
import { authorize, type AuthzActor } from "../core/authz";
import { invalid, notFound } from "../core/errors";
import { nextNumber } from "../core/numbering";
import { enqueueEvent } from "../core/outbox";
import { parseInput } from "../core/records";
import { runTransition } from "../core/stateMachine";
import { createStockDocument, stockDocumentMachine } from "../inv/documents";
import { enrichOligoShipmentLines, OLIGO_LINE_SEQUENCE_SQL } from "./oligoLineSequence";
import { ensureInternalOrderLineKitSpecColumns } from "./kdEvents";
import { orderMachine, visibleUnits } from "./orders";
import { isVariantTwinItem, matchLotVariant } from "@/frontend/utils/lotVariant";

const shipmentSchema = z.object({
  order_id: z.string().uuid(),
  warehouse_id: z.string().uuid("chọn kho xuất"),
  notes: z.string().trim().max(1000).optional().nullable(),
  lines: z
    .array(
      z.object({
        order_line_id: z.string().uuid(),
        lot_id: z.string().uuid().optional().nullable(),
        from_location_id: z.string().uuid(),
        qty: z.coerce.number().positive("số lượng giao phải lớn hơn 0"),
        /** Người xuất xác nhận giao lô khác mã phụ / dạng cung cấp của dòng đặt (ghi nhật ký). */
        allow_variant_mismatch: z.boolean().optional(),
      })
    )
    .min(1, "chọn ít nhất một dòng giao")
    .max(200),
});

/** Lệnh sản xuất Kit sinh ra lô: nguồn chuẩn của mã phụ / dạng cung cấp của lô. */
const LOT_VARIANT_SOURCE_SQL = `
  SELECT po.accessory_set, po.supply_form
    FROM inv.lot l
    JOIN kit.production_order po
      ON (l.origin_entity_type = 'KIT_ORDER' AND po.id = l.origin_entity_id) OR po.lot_id = l.id
   WHERE l.id = $1
   ORDER BY (po.id = l.origin_entity_id) IS TRUE DESC
   LIMIT 1`;

/** Re-derives the order status from delivered quantities and acknowledged shipments (never set by hand). */
export async function syncOrderStatus(tx: Tx, actor: AuthzActor, orderId: string): Promise<void> {
  const o = (
    await tx.query(
      `SELECT o.id, o.status, o.version,
              bool_and(l.qty_delivered >= l.qty) AS full, bool_or(l.qty_delivered > 0) AS any,
              (SELECT bool_and(s.status = 'ACKNOWLEDGED') FROM intake.shipment s WHERE s.order_id = o.id) AS all_ack
         FROM intake.internal_order o JOIN intake.internal_order_line l ON l.order_id = o.id
        WHERE o.id = $1 GROUP BY o.id`,
      [orderId]
    )
  ).rows[0];
  const go = async (action: string) => {
    const cur = (await tx.query("SELECT version FROM intake.internal_order WHERE id = $1", [orderId])).rows[0];
    await runTransition(tx, orderMachine, actor, { id: orderId, action, expectedVersion: cur.version }, { trusted: true });
  };
  if (o.full && o.status !== "DELIVERED" && o.status !== "CLOSED") await go("mark_delivered");
  else if (!o.full && o.any && ["ACCEPTED", "IN_PRODUCTION", "READY"].includes(o.status)) await go("mark_partial");
  const now = (await tx.query("SELECT status FROM intake.internal_order WHERE id = $1", [orderId])).rows[0].status;
  if (now === "DELIVERED" && o.all_ack) await go("close");
}

/**
 * Ships (part of) an internal order from the department's own warehouse: only released, unexpired lots
 * (checked by the stock ledger), never more than ordered. The issue is posted at once and Kinh doanh
 * receives a FactoryShipmentPosted event with lot, expiry and transfer price per line.
 */
export async function postShipment(tx: Tx, actor: AuthzActor, input: unknown) {
  const data = parseInput(shipmentSchema, input);
  const order = (await tx.query("SELECT * FROM intake.internal_order WHERE id = $1 FOR UPDATE", [data.order_id])).rows[0];
  if (!order) throw notFound("đơn nội bộ");
  await authorize(tx, actor, "intake.shipment.post", order.org_unit_id);
  if (!["ACCEPTED", "IN_PRODUCTION", "READY", "PARTIALLY_DELIVERED"].includes(order.status)) throw invalid("Chỉ giao hàng cho đơn đã nhận và chưa giao đủ.");
  const wh = (await tx.query("SELECT owner_org_unit_id FROM master.warehouse WHERE id = $1 AND status = 'ACTIVE'", [data.warehouse_id])).rows[0];
  if (!wh || wh.owner_org_unit_id !== order.org_unit_id) throw invalid("Chỉ xuất giao từ kho của phòng sản xuất đơn này.");

  const code = await nextNumber(tx, "DELIVERY_NOTE");
  const shipment = (
    await tx.query(
      "INSERT INTO intake.shipment (code, order_id, warehouse_id, ship_mode, notes, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING *",
      [code, order.id, data.warehouse_id, order.ship_mode, data.notes ?? null, actor.userId]
    )
  ).rows[0];

  const stockLines: any[] = [];
  const eventLines: any[] = [];
  const variantOverrides: string[] = [];
  for (const [i, l] of data.lines.entries()) {
    const ol = (
      await tx.query(
        `SELECT l.*, l.qty::text AS ordered, l.qty_delivered::text AS delivered, i.base_uom, i.code AS item_code, i.kd_unit_factor::text AS factor
           FROM intake.internal_order_line l JOIN master.item i ON i.id = l.item_id WHERE l.id = $1 AND l.order_id = $2 FOR UPDATE OF l`,
        [l.order_line_id, order.id]
      )
    ).rows[0];
    if (!ol) throw invalid(`Dòng ${i + 1}: không thuộc đơn này.`);
    if (Number(ol.delivered) + l.qty > Number(ol.ordered) + 1e-9) {
      throw invalid(`Dòng ${i + 1} (${ol.kd_item_code}): giao vượt số lượng đặt (đặt ${Number(ol.ordered)}, đã giao ${Number(ol.delivered)}).`, undefined, "OVER_DELIVERY");
    }
    const lot = l.lot_id
      ? (
          await tx.query(
            `SELECT l.code, l.expiry_date, l.mfg_date, l.item_id, i.code AS item_code, i.base_uom, i.kd_unit_factor::text AS factor
               FROM inv.lot l JOIN master.item i ON i.id = l.item_id WHERE l.id = $1`,
            [l.lot_id]
          )
        ).rows[0]
      : null;
    // Lô của mã song sinh mang đuôi mã phụ (vd HI-007.A-B32 cho dòng HI-007.A.B32) được giao cho dòng đó
    const twinLot = Boolean(lot && lot.item_id !== ol.item_id && isVariantTwinItem(ol.item_code, ol.accessory_set, lot.item_code));
    if (l.lot_id && (!lot || (lot.item_id !== ol.item_id && !twinLot))) throw invalid(`Dòng ${i + 1}: lô không thuộc mã hàng ${ol.item_code}.`);
    const stockItem = twinLot
      ? { item_id: lot.item_id as string, base_uom: lot.base_uom as string, factor: Number(lot.factor) || 1 }
      : { item_id: ol.item_id as string, base_uom: ol.base_uom as string, factor: Number(ol.factor) || 1 };
    if (l.lot_id && lot) {
      const src = (await tx.query(LOT_VARIANT_SOURCE_SQL, [l.lot_id])).rows[0];
      const m = matchLotVariant(ol, { lot_code: lot.code, accessory_set: src?.accessory_set, supply_form: src?.supply_form });
      if (m.status === "MISMATCH") {
        if (!l.allow_variant_mismatch) {
          throw invalid(
            `Dòng ${i + 1} (${ol.kd_item_code}): ${m.message} Chọn lô đúng biến thể hoặc xác nhận giao thay thế.`,
            undefined,
            "LOT_VARIANT_MISMATCH"
          );
        }
        variantOverrides.push(`Dòng ${i + 1}: ${m.message}`);
      }
    }
    await tx.query("UPDATE intake.internal_order_line SET qty_delivered = qty_delivered + $2 WHERE id = $1", [ol.id, l.qty]);
    await tx.query(
      "INSERT INTO intake.shipment_line (shipment_id, order_line_id, item_id, lot_id, from_location_id, qty) VALUES ($1, $2, $3, $4, $5, $6)",
      [shipment.id, ol.id, stockItem.item_id, l.lot_id ?? null, l.from_location_id, l.qty]
    );
    stockLines.push({ item_id: stockItem.item_id, lot_id: l.lot_id ?? null, from_location_id: l.from_location_id, qty: Math.round(l.qty * stockItem.factor * 1e6) / 1e6, uom: stockItem.base_uom });
    eventLines.push({
      line_index: ol.kd_line_index,
      product_code: ol.kd_item_code,
      product_name: ol.kd_item_name,
      unit: ol.kd_unit,
      quantity: l.qty,
      unit_price: Number(ol.transfer_price),
      lot_number: lot?.code ?? null,
      expiry_date: lot?.expiry_date ?? null,
      manufacture_date: lot?.mfg_date ?? null,
    });
  }

  const doc = await createStockDocument(
    tx,
    actor,
    { doc_type: "ISSUE", reason_code: "DELIVERY", warehouse_id: data.warehouse_id, source_entity_type: "SHIPMENT", source_entity_id: shipment.id, lines: stockLines },
    { trusted: true }
  );
  await runTransition(tx, stockDocumentMachine, actor, { id: doc.id, action: "post", expectedVersion: doc.version }, { trusted: true });
  await tx.query("UPDATE intake.shipment SET stock_document_id = $2 WHERE id = $1", [shipment.id, doc.id]);

  // Nếu lô vừa xuất giao là Thiết bị đã QC đạt (origin_entity_type = 'DEVICE_UNIT' hoặc trùng serial_no), đồng bộ trạng thái DELIVERED trên DHR thiết bị
  const shippedLotIds = stockLines.map((sl) => sl.lot_id).filter(Boolean) as string[];
  if (shippedLotIds.length > 0) {
    await tx.query(
      `UPDATE device.device_unit du
          SET status = 'DELIVERED',
              delivered_at = COALESCE(du.delivered_at, now()),
              customer_name = COALESCE(NULLIF(du.customer_name, ''), $2),
              version = du.version + 1,
              updated_at = now(),
              updated_by = $3
         FROM inv.lot lt
        WHERE lt.id = ANY($1::uuid[])
          AND du.status = 'QA_PASSED'
          AND (
            (lt.origin_entity_type = 'DEVICE_UNIT' AND lt.origin_entity_id = du.id)
            OR upper(du.serial_no) = upper(lt.code)
          )`,
      [shippedLotIds, order.ship_to || null, actor.userId]
    );
  }

  await syncOrderStatus(tx, actor, order.id);
  await enqueueEvent(
    tx,
    "FactoryShipmentPosted",
    { shipment_id: shipment.id, shipment_code: code, kd_po_code: order.kd_po_code, ship_mode: order.ship_mode, ship_to: order.ship_to, lines: eventLines },
    "KD"
  );
  await writeAudit(tx, actor, { entityType: "shipment", entityId: shipment.id, action: "post", changes: {
      code: [null, code],
      order: [null, order.code],
      ...(variantOverrides.length ? { variant_mismatch_confirmed: [null, variantOverrides] } : {}),
    },
  });
  return shipment;
}

/** Drop ship: the goods reached the end customer; the signed hand-over record is mandatory. */
export async function markDropShipDelivered(tx: Tx, actor: AuthzActor, shipmentId: string, input: unknown) {
  const { attachment_id } = parseInput(z.object({ attachment_id: z.string().uuid("tải lên biên bản giao nhận có chữ ký khách") }), input);
  const s = (await tx.query("SELECT s.*, o.org_unit_id, o.kd_po_code FROM intake.shipment s JOIN intake.internal_order o ON o.id = s.order_id WHERE s.id = $1 FOR UPDATE OF s", [shipmentId])).rows[0];
  if (!s) throw notFound("phiếu giao");
  await authorize(tx, actor, "intake.shipment.post", s.org_unit_id);
  if (s.ship_mode !== "DROP_SHIP" || s.status !== "POSTED") throw invalid("Chỉ phiếu giao thẳng vừa xuất mới xác nhận đã giao khách.");
  const att = (await tx.query("SELECT category, file_name FROM core.attachment WHERE id = $1 AND entity_type = 'shipment' AND entity_id = $2 AND voided_at IS NULL", [attachment_id, shipmentId])).rows[0];
  if (!att || att.category !== "SIGNED_RECORD") throw invalid("Biên bản phải là file loại 'biên bản có chữ ký' đính kèm vào phiếu giao này.");
  await tx.query(
    "UPDATE intake.shipment SET status = 'DELIVERED', proof_attachment_id = $2, delivered_at = now(), version = version + 1, updated_at = now(), updated_by = $3 WHERE id = $1",
    [shipmentId, attachment_id, actor.userId]
  );
  await writeAudit(tx, actor, { entityType: "shipment", entityId: shipmentId, action: "deliver", changes: { status: ["POSTED", "DELIVERED"], proof: [null, att.file_name] } });
  await enqueueEvent(tx, "FactoryShipmentDelivered", { shipment_id: shipmentId, kd_po_code: s.kd_po_code, proof_file_name: att.file_name }, "KD");
}

/** Drop ship hand-over: the signed record is stored (checksummed) and the shipment marked delivered, together. */
export async function deliverDropShipWithProof(tx: Tx, actor: AuthzActor, shipmentId: string, file: { fileName: string; mimeType: string; data: Buffer }) {
  const s = (await tx.query("SELECT o.org_unit_id FROM intake.shipment s JOIN intake.internal_order o ON o.id = s.order_id WHERE s.id = $1", [shipmentId])).rows[0];
  if (!s) throw notFound("phiếu giao");
  await authorize(tx, actor, "intake.shipment.post", s.org_unit_id);
  const att = await saveAttachment(tx, actor, { entityType: "shipment", entityId: shipmentId, category: "SIGNED_RECORD", ...file });
  await markDropShipDelivered(tx, actor, shipmentId, { attachment_id: att.id });
}

/**
 * Lists all delivery notes (Phiếu Xuất Giao Hàng) visible to the current actor across their accessible
 * internal-order departments, enriched with linked Internal Order, KD PO, Warehouse, Stock Document and itemized lines.
 */
export async function listShipments(
  tx: Tx,
  actor: AuthzActor,
  filters?: { orderId?: string | null; status?: string | null; moduleKey?: string | null }
) {
  await ensureInternalOrderLineKitSpecColumns(tx);
  const units = await visibleUnits(tx, actor);
  if (units !== "ALL" && !units.length) return [];
  const orderId = filters?.orderId?.trim() || null;
  const status = filters?.status?.trim() || null;
  const moduleKey = filters?.moduleKey?.trim() || null;

  const rows = (
    await tx.query(
      `SELECT s.id, s.code, s.order_id, s.kind, s.status, s.ship_mode, s.created_at, s.delivered_at,
              s.kd_acknowledged_at, s.kd_inbound_code, s.notes, s.version,
              (SELECT d.recipient FROM oligo.delivery d WHERE d.shipment_id = s.id LIMIT 1) AS delivery_recipient,
              s.warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name,
              s.stock_document_id, sd.code AS stock_doc_code,
              up.display_name AS created_by_name,
              o.code AS order_code, o.kd_po_code, o.kd_so_code, o.ship_to,
              o.requested_date, o.committed_date, o.notes AS order_notes,
              o.org_unit_id, u.code AS org_unit_code, u.name AS org_unit_name, u.module_key,
              COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                  'id', sl.id,
                  'order_line_id', sl.order_line_id,
                  'item_id', sl.item_id,
                  'item_code', COALESCE(i.code, ol.kd_item_code),
                  'kd_item_code', ol.kd_item_code,
                  'item_name', COALESCE(ol.kd_item_name, i.name),
                  'unit', COALESCE(ol.kd_unit, i.base_uom, 'ĐV'),
                  'base_uom', i.base_uom,
                  'qty', sl.qty::float,
                  'ordered_qty', ol.qty::float,
                  'transfer_price', ol.transfer_price::float,
                  'lot_id', sl.lot_id,
                  'lot_code', COALESCE(l.code, oseq.code),
                  'mfg_date', COALESCE(l.mfg_date, oseq.mfg_date)::text,
                  'expiry_date', l.expiry_date::text,
                  'location_code', loc.code,
                  '_oligo_seq_id', oseq.sequence_id,
                  '_oligo_seq_name', oseq.seq_name,
                  '_oligo_base_count', oseq.base_count,
                  '_oligo_tube_count', oseq.tube_count,
                  '_oligo_seq_str', COALESCE(oseq.normalized_sequence, oseq.raw_sequence),
                  '_oligo_scale', oseq.scale_code,
                  '_oligo_purification', oseq.purification,
                  '_oligo_format', oseq.format,
                  '_oligo_product_type', oseq.product_type,
                  '_oligo_line_spec', concat_ws(' | ', ol.specification, ol.line_notes)
                ) ORDER BY ol.line_no, sl.id)
                  FROM intake.shipment_line sl
                  JOIN intake.internal_order_line ol ON ol.id = sl.order_line_id
                  LEFT JOIN master.item i ON i.id = sl.item_id
                  LEFT JOIN inv.lot l ON l.id = sl.lot_id
                  LEFT JOIN master.location loc ON loc.id = sl.from_location_id
                  -- Phiếu giao Oligo: lấy mã trình tự, tên trình tự & NSX theo delivery/đơn Oligo liên kết
                  LEFT JOIN LATERAL (${OLIGO_LINE_SEQUENCE_SQL}) oseq ON (s.kind = 'OLIGO' OR u.module_key = 'OLIGO')
                 WHERE sl.shipment_id = s.id
              ), '[]'::jsonb) AS lines
         FROM intake.shipment s
         JOIN intake.internal_order o ON o.id = s.order_id
         JOIN core.org_unit u ON u.id = o.org_unit_id
         LEFT JOIN master.warehouse w ON w.id = s.warehouse_id
         LEFT JOIN inv.stock_document sd ON sd.id = s.stock_document_id
         LEFT JOIN core.user_profile up ON up.user_id = s.created_by
        WHERE ($1::uuid[] IS NULL OR o.org_unit_id = ANY($1::uuid[]))
          AND ($2::uuid IS NULL OR s.order_id = $2::uuid)
          AND ($3::text IS NULL OR s.status = $3)
          AND ($4::text IS NULL OR u.module_key = $4)
        ORDER BY s.created_at DESC
        LIMIT 300`,
      [units === "ALL" ? null : units, orderId, status, moduleKey]
    )
  ).rows;
  return enrichOligoShipmentLines(tx, rows);
}

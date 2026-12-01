import { z } from "zod/v3";
import type { Tx } from "../core/db";
import { authorizeAnywhere, authorizeAnywhereOneOf, hasFactoryPermission, SYSTEM_ACTOR, type AuthzActor } from "../core/authz";
import { invalid, notFound } from "../core/errors";
import { parseInput } from "../core/records";
import { runTransition } from "../core/stateMachine";
import { canActorApproveCentralWarehouseTransfer, dispatchInterWarehouseFefo, ensureWarehouseOpsSchema } from "../inv/warehouseOps";
import { createInternalOrderManual, dispatchInternalOrderLineToProduction } from "../intake/orderDispatchOps";
import { addDays, vnToday } from "../core/dates";
import { addSequences, createOligoOrder } from "../oligo/orders";
import { createRequest, prMachine } from "./requests";
import { createOrder, poMachine, syncRequestStatus } from "./orders";
import "./permissions";
import "../inv/permissions";

let supplyChainSchemaEnsured = false;

export async function ensureSupplyChainSchema(_tx: Tx): Promise<void> {
  if (supplyChainSchemaEnsured) return;
  supplyChainSchemaEnsured = true;
}

export async function getSupplyChainOverview(tx: Tx, actor: AuthzActor) {
  await authorizeAnywhere(tx, actor, "purchase.pr.view");
  await ensureSupplyChainSchema(tx);
  const today = vnToday();

  const defaultSupplier = (
    await tx.query("SELECT id, code, name FROM master.partner WHERE is_supplier = true AND status = 'ACTIVE' ORDER BY code LIMIT 1")
  ).rows[0];

  const open_pr_lines_dispatch = (
    await tx.query(
      `SELECT l.id AS pr_line_id, pr.id AS pr_id, pr.code AS pr_code, pr.status AS pr_status,
              COALESCE(pr.priority, 'NORMAL') AS priority,
              pr.needed_by::text AS needed_by,
              CASE WHEN pr.needed_by IS NOT NULL THEN (pr.needed_by - $1::date)::int ELSE NULL END AS days_until_needed,
              pr.reason, pr.version AS pr_version, pr.requires_bod,
              o.id AS org_unit_id, o.code AS org_unit_code, o.name AS org_unit_name,
              w.id AS warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name,
              i.id AS item_id, i.code AS item_code, i.name AS item_name, l.uom,
              l.qty::float AS qty_requested, l.qty_ordered::float AS qty_ordered,
              (l.qty - l.qty_ordered)::float AS qty_open,
              COALESCE(
                l.est_price::float,
                (SELECT pol.unit_price::float FROM purchase.purchase_order_line pol WHERE pol.item_id = i.id AND pol.unit_price > 0 ORDER BY pol.id DESC LIMIT 1),
                180000
              ) AS suggested_price,
              COALESCE((
                SELECT sum(b.qty_on_hand - b.qty_reserved)::float
                  FROM inv.stock_balance b
                  JOIN master.location loc ON loc.id = b.location_id
                  JOIN master.warehouse wh ON wh.id = loc.warehouse_id
                  LEFT JOIN inv.lot lot ON lot.id = b.lot_id
                 WHERE b.item_id = i.id
                   AND wh.code = 'KHO-TONG'
                   AND loc.is_quarantine = false
                   AND COALESCE(lot.status, 'RELEASED') = 'RELEASED'
                   AND (b.qty_on_hand - b.qty_reserved) > 0
              ), 0) AS hub_available_qty,
              COALESCE((
                SELECT sum(b.qty_on_hand - b.qty_reserved)::float
                  FROM inv.stock_balance b
                  JOIN master.location loc ON loc.id = b.location_id
                  LEFT JOIN inv.lot lot ON lot.id = b.lot_id
                 WHERE b.item_id = i.id
                   AND loc.warehouse_id = w.id
                   AND loc.is_quarantine = false
                   AND COALESCE(lot.status, 'RELEASED') = 'RELEASED'
                   AND (b.qty_on_hand - b.qty_reserved) > 0
              ), 0) AS dept_available_qty,
              COALESCE(other_wh.avail_qty, 0)::float AS other_branch_available_qty,
              other_wh.warehouse_id AS other_branch_warehouse_id,
              other_wh.warehouse_code AS other_branch_warehouse_code,
              i.item_type,
              COALESCE(i.is_manufacturable, false) AS is_manufacturable,
              EXISTS (
                SELECT 1 FROM kit.bom kb
                 WHERE kb.product_item_id = i.id AND kb.status = 'EFFECTIVE'
              ) AS has_kit_bom,
              l.notes AS line_notes,
              po_info.po_code AS linked_po_code,
              po_info.po_status AS linked_po_status,
              mo_info.mo_code AS linked_mo_code,
              mo_info.mo_status AS linked_mo_status,
              oligo_info.oligo_order_code AS linked_oligo_code,
              oligo_info.oligo_order_status AS linked_oligo_status
         FROM purchase.purchase_request_line l
         JOIN purchase.purchase_request pr ON pr.id = l.pr_id
         JOIN core.org_unit o ON o.id = pr.org_unit_id
         JOIN master.warehouse w ON w.id = pr.target_warehouse_id
         JOIN master.item i ON i.id = l.item_id
         LEFT JOIN LATERAL (
           SELECT wh2.id AS warehouse_id,
                  wh2.code AS warehouse_code,
                  sum(b2.qty_on_hand - b2.qty_reserved)::float AS avail_qty
             FROM inv.stock_balance b2
             JOIN master.location loc2 ON loc2.id = b2.location_id
             JOIN master.warehouse wh2 ON wh2.id = loc2.warehouse_id
             LEFT JOIN inv.lot lot2 ON lot2.id = b2.lot_id
            WHERE b2.item_id = i.id
              AND wh2.status = 'ACTIVE'
              AND wh2.code <> 'KHO-TONG'
              AND wh2.id <> w.id
              AND loc2.is_quarantine = false
              AND COALESCE(lot2.status, 'RELEASED') = 'RELEASED'
              AND (b2.qty_on_hand - b2.qty_reserved) > 0
            GROUP BY wh2.id, wh2.code
            ORDER BY (wh2.code = 'KHO-KIT') DESC, sum(b2.qty_on_hand - b2.qty_reserved) DESC
            LIMIT 1
         ) other_wh ON true
         LEFT JOIN LATERAL (
           SELECT po.code AS po_code, po.status AS po_status
             FROM purchase.purchase_order_line pol
             JOIN purchase.purchase_order po ON po.id = pol.po_id
            WHERE pol.pr_line_id = l.id AND po.status <> 'CANCELLED'
            ORDER BY po.created_at DESC
            LIMIT 1
         ) po_info ON true
         LEFT JOIN LATERAL (
           SELECT kpo.code AS mo_code, kpo.status AS mo_status
             FROM intake.internal_order io
             JOIN intake.internal_order_line iol ON iol.order_id = io.id AND iol.item_id = l.item_id
             LEFT JOIN kit.production_order kpo ON kpo.internal_order_line_id = iol.id AND kpo.status <> 'CANCELLED'
            WHERE io.kd_so_code = pr.code AND io.status <> 'CANCELLED'
            ORDER BY kpo.created_at DESC NULLS LAST, io.created_at DESC
            LIMIT 1
         ) mo_info ON true
         LEFT JOIN LATERAL (
           SELECT oo.code AS oligo_order_code, oo.status AS oligo_order_status
             FROM intake.internal_order io
             JOIN intake.internal_order_line iol ON iol.order_id = io.id AND iol.item_id = l.item_id
             JOIN oligo.oligo_order oo ON oo.internal_order_id = io.id AND oo.status <> 'CANCELLED'
            WHERE io.kd_so_code = pr.code AND io.status <> 'CANCELLED'
            ORDER BY oo.created_at DESC
            LIMIT 1
         ) oligo_info ON true
        WHERE pr.status IN ('DRAFT', 'SUBMITTED', 'PENDING_BOD', 'APPROVED', 'ORDERED')
          AND EXISTS (
            SELECT 1 FROM purchase.purchase_request_line l_open
             WHERE l_open.pr_id = pr.id AND l_open.qty > l_open.qty_ordered
          )
        ORDER BY
          CASE COALESCE(pr.priority, 'NORMAL') WHEN 'URGENT' THEN 1 WHEN 'HIGH' THEN 2 ELSE 3 END,
          pr.needed_by ASC NULLS LAST,
          pr.created_at DESC,
          l.line_no ASC
        LIMIT 100`,
      [today]
    )
  ).rows;

  const mrp_shortage_radar = (
    await tx.query(
      `WITH stock_agg AS (
         SELECT b.item_id,
                COALESCE(sum(b.qty_on_hand - b.qty_reserved) FILTER (
                  WHERE w.code = 'KHO-TONG' AND loc.is_quarantine = false AND COALESCE(lot.status, 'RELEASED') = 'RELEASED' AND (b.qty_on_hand - b.qty_reserved) > 0
                ), 0)::float AS hub_available,
                COALESCE(sum(b.qty_on_hand - b.qty_reserved) FILTER (
                  WHERE w.code <> 'KHO-TONG' AND loc.is_quarantine = false AND COALESCE(lot.status, 'RELEASED') = 'RELEASED' AND (b.qty_on_hand - b.qty_reserved) > 0
                ), 0)::float AS branch_available
           FROM inv.stock_balance b
           JOIN master.location loc ON loc.id = b.location_id
           JOIN master.warehouse w ON w.id = loc.warehouse_id
           LEFT JOIN inv.lot lot ON lot.id = b.lot_id
          WHERE b.qty_on_hand > 0
          GROUP BY b.item_id
       ),
       pr_agg AS (
         SELECT prl.item_id,
                COALESCE(sum(prl.qty - prl.qty_ordered), 0)::float AS open_pr_qty
           FROM purchase.purchase_request_line prl
           JOIN purchase.purchase_request pr ON pr.id = prl.pr_id
          WHERE pr.status IN ('DRAFT', 'SUBMITTED', 'PENDING_BOD', 'APPROVED')
            AND prl.qty > prl.qty_ordered
          GROUP BY prl.item_id
       ),
       po_agg AS (
         SELECT pol.item_id,
                COALESCE(sum(pol.qty_ordered - pol.qty_received), 0)::float AS open_po_qty
           FROM purchase.purchase_order_line pol
           JOIN purchase.purchase_order po ON po.id = pol.po_id
          WHERE po.status IN ('DRAFT', 'ISSUED', 'PARTIALLY_RECEIVED')
            AND pol.qty_ordered > pol.qty_received
          GROUP BY pol.item_id
       ),
       last_price_agg AS (
         SELECT DISTINCT ON (pol.item_id) pol.item_id, pol.unit_price::float AS last_price
           FROM purchase.purchase_order_line pol
          WHERE pol.unit_price > 0
          ORDER BY pol.item_id, pol.id DESC
       )
       SELECT i.id AS item_id, i.code AS item_code, i.name AS item_name, i.item_type, i.base_uom,
              COALESCE(i.min_safety_stock, 10)::float AS min_safety_stock,
              COALESCE(i.reorder_qty, 50)::float AS reorder_qty,
              COALESCE(i.lead_time_days, 14)::int AS lead_time_days,
              COALESCE(sa.hub_available, 0) AS hub_available,
              COALESCE(sa.branch_available, 0) AS branch_available,
              COALESCE(pra.open_pr_qty, 0) AS open_pr_qty,
              COALESCE(poa.open_po_qty, 0) AS open_po_qty,
              COALESCE(lpa.last_price, 220000) AS last_price
         FROM master.item i
         LEFT JOIN stock_agg sa ON sa.item_id = i.id
         LEFT JOIN pr_agg pra ON pra.item_id = i.id
         LEFT JOIN po_agg poa ON poa.item_id = i.id
         LEFT JOIN last_price_agg lpa ON lpa.item_id = i.id
        WHERE i.status = 'ACTIVE' AND i.is_purchasable = true
        ORDER BY ((COALESCE(sa.hub_available, 0) + COALESCE(sa.branch_available, 0) + COALESCE(poa.open_po_qty, 0)) - COALESCE(i.min_safety_stock, 10)::float) ASC, i.code ASC
        LIMIT 25`
    )
  ).rows.map((r) => ({
    ...r,
    preferred_supplier_id: defaultSupplier?.id ?? null,
    preferred_supplier_name: defaultSupplier?.name ?? "NCC Chuẩn ASL",
  }));

  const active_pos_tracking = (
    await tx.query(
      `SELECT po.id, po.code, po.status, po.order_date::text AS order_date,
              po.expected_date::text AS expected_date,
              CASE WHEN po.expected_date IS NOT NULL THEN (po.expected_date - $1::date)::int ELSE NULL END AS days_to_eta,
              po.total_amount::float AS total_amount,
              p.id AS supplier_id, p.code AS supplier_code, p.name AS supplier_name,
              (SELECT count(*)::int FROM purchase.purchase_order_line l WHERE l.po_id = po.id) AS line_count,
              (SELECT COALESCE(sum(l.qty_ordered - l.qty_received), 0)::float FROM purchase.purchase_order_line l WHERE l.po_id = po.id) AS qty_remaining
         FROM purchase.purchase_order po
         JOIN master.partner p ON p.id = po.supplier_id
        WHERE po.status IN ('DRAFT', 'ISSUED', 'PARTIALLY_RECEIVED')
        ORDER BY po.expected_date ASC NULLS LAST, po.created_at DESC
        LIMIT 30`,
      [today]
    )
  ).rows;

  const supplier_scorecard = (
    await tx.query(
      `SELECT p.id, p.code, p.name, p.tax_code, p.is_supplier, p.is_subcontractor,
              p.address, p.payment_terms,
              COALESCE(p.asl_status, 'APPROVED') AS asl_status,
              COALESCE(p.lead_time_days, 7)::int AS lead_time_days,
              COALESCE(p.category_domain, 'BIOCHEM') AS category_domain,
              (SELECT count(*)::int FROM purchase.purchase_order po WHERE po.supplier_id = p.id AND po.status <> 'CANCELLED') AS po_count,
              (SELECT COALESCE(sum(po.total_amount), 0)::float FROM purchase.purchase_order po WHERE po.supplier_id = p.id AND po.status <> 'CANCELLED') AS total_spend,
              (SELECT count(*)::int FROM inv.lot lot WHERE lot.supplier_id = p.id) AS total_lots,
              (SELECT count(*)::int FROM inv.lot lot WHERE lot.supplier_id = p.id AND lot.status = 'RELEASED') AS released_lots,
              (SELECT count(*)::int FROM inv.lot lot WHERE lot.supplier_id = p.id AND lot.status = 'REJECTED') AS rejected_lots
         FROM master.partner p
        WHERE p.status = 'ACTIVE'
        ORDER BY p.code ASC`
    )
  ).rows.map((s) => {
    const totalChecked = Number(s.released_lots) + Number(s.rejected_lots);
    const iqc_pass_pct = totalChecked > 0 ? Math.round((Number(s.released_lots) / totalChecked) * 100) : 100;
    const otd_pct = s.asl_status === "CONDITIONAL" ? 85 : s.asl_status === "DISQUALIFIED" ? 60 : 96;
    return {
      ...s,
      iqc_pass_pct,
      otd_pct,
    };
  });

  const pending_transfer_requests = (
    await tx.query(
      `SELECT d.id, d.code, d.reason_code, d.status, d.version, d.created_at, d.notes, d.created_by,
              w.id AS source_warehouse_id, w.code AS source_warehouse_code, up.display_name AS created_by_name,
              ARRAY(
                SELECT DISTINCT tw.code
                  FROM inv.stock_document_line dl
                  LEFT JOIN master.location tl ON tl.id = dl.to_location_id
                  LEFT JOIN master.warehouse tw ON tw.id = tl.warehouse_id
                 WHERE dl.document_id = d.id AND tw.code IS NOT NULL
              ) AS target_warehouse_codes,
              ARRAY(
                SELECT i.code || ' — ' || i.name || ' (' || dl.qty::float || ' ' || dl.uom ||
                       CASE WHEN lot.code IS NOT NULL THEN ' · Lô ' || lot.code ELSE '' END || ' · ' ||
                       COALESCE(fl.code, '') || ' ➔ ' ||
                       CASE WHEN tw.id IS NOT NULL AND tw.id <> d.warehouse_id THEN tw.code || '·' || tl.code ELSE COALESCE(tl.code, '') END || ')'
                  FROM inv.stock_document_line dl
                  JOIN master.item i ON i.id = dl.item_id
                  LEFT JOIN inv.lot lot ON lot.id = dl.lot_id
                  LEFT JOIN master.location fl ON fl.id = dl.from_location_id
                  LEFT JOIN master.location tl ON tl.id = dl.to_location_id
                  LEFT JOIN master.warehouse tw ON tw.id = tl.warehouse_id
                 WHERE dl.document_id = d.id
                 ORDER BY dl.line_no
              ) AS line_summaries
         FROM inv.stock_document d
         JOIN master.warehouse w ON w.id = d.warehouse_id
         LEFT JOIN core.user_profile up ON up.user_id = d.created_by
        WHERE d.doc_type = 'TRANSFER'
          AND d.status = 'DRAFT'
        ORDER BY d.created_at DESC
        LIMIT 50`
    )
  ).rows;

  const can_approve_transfer = await canActorApproveCentralWarehouseTransfer(tx, actor);

  const kpis = {
    urgent_pr_count: open_pr_lines_dispatch.filter((x) => x.priority === "URGENT" || (x.days_until_needed !== null && x.days_until_needed <= 3)).length,
    open_inbox_lines_count: open_pr_lines_dispatch.filter((x) => ["APPROVED", "ORDERED"].includes(x.pr_status)).length,
    hub_fulfillable_lines_count: open_pr_lines_dispatch.filter((x) => x.warehouse_code !== "KHO-TONG" && Number(x.hub_available_qty) > 0).length,
    active_po_count: active_pos_tracking.length,
    overdue_po_count: active_pos_tracking.filter((p) => p.days_to_eta !== null && p.days_to_eta < 0).length,
    low_stock_items_count: mrp_shortage_radar.filter((m) => Number(m.hub_available) + Number(m.branch_available) < Number(m.min_safety_stock)).length,
    pending_transfer_count: pending_transfer_requests.length,
  };

  return {
    can_approve_transfer,
    kpis,
    pending_transfer_requests,
    open_pr_lines_dispatch,
    mrp_shortage_radar,
    active_pos_tracking,
    supplier_scorecard,
  };
}

const fulfillFromHubSchema = z.object({
  pr_line_id: z.string().uuid(),
  source_warehouse_id: z.string().uuid().optional().nullable(),
  qty: z.coerce.number().positive().optional(),
});

/**
 * Fulfill an open PR line directly from `KHO-TONG · A1` or another branch warehouse (e.g. `KHO-KIT`)
 * via FEFO Inter-Warehouse Transfer without needing to buy externally!
 */
export async function fulfillPrLineFromCentralHub(tx: Tx, actor: AuthzActor, input: unknown) {
  await authorizeAnywhereOneOf(tx, actor, ["inv.document.post", "inv.document.create", "purchase.po.manage", "purchase.pr.approve"]);
  const d = parseInput(fulfillFromHubSchema, input);
  const line = (
    await tx.query(
      `SELECT l.id, l.pr_id, l.item_id, l.uom, l.notes, (l.qty - l.qty_ordered)::float AS qty_open,
              pr.code AS pr_code, pr.target_warehouse_id, w.code AS warehouse_code
         FROM purchase.purchase_request_line l
         JOIN purchase.purchase_request pr ON pr.id = l.pr_id
         JOIN master.warehouse w ON w.id = pr.target_warehouse_id
        WHERE l.id = $1 FOR UPDATE OF l`,
      [d.pr_line_id]
    )
  ).rows[0];
  if (!line) throw notFound("Dòng đề nghị mua");

  const srcWh = d.source_warehouse_id
    ? (await tx.query("SELECT id, code, name FROM master.warehouse WHERE id = $1 AND status = 'ACTIVE' LIMIT 1", [d.source_warehouse_id])).rows[0]
    : (await tx.query("SELECT id, code, name FROM master.warehouse WHERE code = 'KHO-TONG' AND status = 'ACTIVE' LIMIT 1")).rows[0];
  if (!srcWh) throw notFound("Kho nguồn cấp phát");

  if (line.target_warehouse_id === srcWh.id) {
    throw invalid(`Kho nhận (${line.warehouse_code}) trùng với kho nguồn (${srcWh.code}). Vui lòng chọn kho nguồn khác hoặc đặt PO mua hàng.`);
  }

  const availRes = (
    await tx.query(
      `SELECT COALESCE(sum(b.qty_on_hand - b.qty_reserved), 0)::float AS avail
         FROM inv.stock_balance b
         JOIN master.location loc ON loc.id = b.location_id
         LEFT JOIN inv.lot lot ON lot.id = b.lot_id
        WHERE loc.warehouse_id = $1
          AND b.item_id = $2
          AND loc.is_quarantine = false
          AND COALESCE(lot.status, 'RELEASED') = 'RELEASED'
          AND (b.qty_on_hand - b.qty_reserved) > 0`,
      [srcWh.id, line.item_id]
    )
  ).rows[0];
  const maxTransfer = Math.min(Number(line.qty_open), Number(availRes?.avail ?? 0));
  const transferQty = d.qty ? Math.min(d.qty, maxTransfer) : maxTransfer;
  if (!(transferQty > 0)) {
    throw invalid(`Kho nguồn (${srcWh.code}) hiện không có sẵn tồn khả dụng (RELEASED) cho vật tư này.`);
  }

  const dispatchResult = await dispatchInterWarehouseFefo(tx, actor, {
    source_warehouse_id: srcWh.id,
    target_warehouse_id: line.target_warehouse_id,
    item_id: line.item_id,
    qty: transferQty,
    auto_post: true,
    notes: `[Cấp phát điều phối PR ${line.pr_code}] Điều chuyển FEFO từ ${srcWh.code} sang ${line.warehouse_code}`,
  });

  const lotRows = (
    await tx.query(
      `SELECT DISTINCT COALESCE(lot.code, 'Không lô') AS lot_code
         FROM inv.stock_document_line dl
         LEFT JOIN inv.lot lot ON lot.id = dl.lot_id
        WHERE dl.document_id = $1`,
      [dispatchResult.document.id]
    )
  ).rows as Array<{ lot_code: string }>;
  const lotCodesStr = lotRows.map((r) => r.lot_code).join(", ") || "FEFO";
  const todayStr = vnToday();

  const tagNote = `[✅ Đã cấp ${transferQty} ${line.uom} từ ${srcWh.code} · Số Lot: ${lotCodesStr} ·Ngày ${todayStr} · Phiếu ${dispatchResult.document.code}]`;
  const cleanedPrevNotes = String(line.notes || "")
    .replace(/\[⏳ Đang chờ P\.SX[^\]]*\]/g, "")
    .trim();
  const mergedNotes = cleanedPrevNotes ? `${cleanedPrevNotes} ${tagNote}`.slice(0, 500) : tagNote;
  await tx.query("UPDATE purchase.purchase_request_line SET qty_ordered = qty_ordered + $2, notes = $3 WHERE id = $1", [
    line.id,
    transferQty,
    mergedNotes,
  ]);
  await syncRequestStatus(tx, SYSTEM_ACTOR, [line.pr_id]);

  return {
    transferred_qty: transferQty,
    document_code: dispatchResult.document.code,
    lot_codes: lotCodesStr,
    fulfilled_date: todayStr,
    from_warehouse: srcWh.code,
    to_warehouse: line.warehouse_code,
  };
}

const dispatchPrLineToProductionSchema = z.object({
  pr_line_id: z.string().uuid(),
});

/**
 * Khi dòng đề nghị cấp vật tư (PR) là Bán thành phẩm / Dung dịch pha chế nội bộ (P.Mix / P.Tách chiết / Sản xuất Kit)
 * mà các kho chưa có sẵn tồn: Cung ứng bấm 1-Click chuyển sang Phòng Sản xuất Kit (Anh Đoàn Hồng Sơn) để tạo Đơn nội bộ & Lệnh sản xuất (MO...).
 */
export async function dispatchPrLineToProduction(tx: Tx, actor: AuthzActor, input: unknown) {
  await authorizeAnywhereOneOf(tx, actor, ["purchase.po.manage", "purchase.pr.approve", "intake.order.view", "kit.order.manage"]);
  const d = parseInput(dispatchPrLineToProductionSchema, input);

  const line = (
    await tx.query(
      `SELECT l.id, l.pr_id, l.item_id, l.uom, l.notes, (l.qty - l.qty_ordered)::float AS qty_open,
              pr.code AS pr_code, pr.reason, pr.needed_by::text AS needed_by,
              o.name AS requester_org_name, w.code AS target_warehouse_code,
              i.code AS item_code, i.name AS item_name
         FROM purchase.purchase_request_line l
         JOIN purchase.purchase_request pr ON pr.id = l.pr_id
         JOIN core.org_unit o ON o.id = pr.org_unit_id
         JOIN master.warehouse w ON w.id = pr.target_warehouse_id
         JOIN master.item i ON i.id = l.item_id
        WHERE l.id = $1 FOR UPDATE OF l`,
      [d.pr_line_id]
    )
  ).rows[0];
  if (!line) throw notFound("Dòng đề nghị cấp vật tư");
  const qtyToProduce = Math.max(1, Number(line.qty_open) || 1);

  const sysActor: AuthzActor = { ...actor, isSystem: true };
  const internalOrder = await createInternalOrderManual(
    tx,
    sysActor,
    {
      target_module: "KIT",
      kd_po_code: `PO-${line.pr_code}-${line.item_code}`,
      kd_so_code: line.pr_code,
      ship_mode: "TO_KD",
      customer_name: `${line.requester_org_name} (${line.target_warehouse_code})`,
      requested_date: line.needed_by || undefined,
      notes: `[Pha chế / SX cấp cho ${line.requester_org_name} theo ${line.pr_code}] ${line.reason || ""}`.trim(),
      auto_accept: true,
      lines: [
        {
          item_id: line.item_id,
          qty: qtyToProduce,
          transfer_price: 0,
        },
      ],
    },
    { trustedSystem: true }
  );

  const ioLine = (
    await tx.query("SELECT id FROM intake.internal_order_line WHERE order_id = $1 ORDER BY line_no ASC LIMIT 1", [internalOrder.id])
  ).rows[0];

  let productionOrderCode: string | null = null;
  let dispatchWarning: string | null = null;

  if (ioLine) {
    await tx.query("SAVEPOINT sp_pr_line_to_kit_mo");
    try {
      const dispatched = await dispatchInternalOrderLineToProduction(tx, actor, {
        order_id: internalOrder.id,
        line_id: ioLine.id,
        qty: qtyToProduce,
      });
      await tx.query("RELEASE SAVEPOINT sp_pr_line_to_kit_mo");
      productionOrderCode = dispatched?.order_code ?? null;
    } catch (err: any) {
      await tx.query("ROLLBACK TO SAVEPOINT sp_pr_line_to_kit_mo").catch(() => {});
      dispatchWarning = err?.message || "Đã tạo Đơn nội bộ, chờ thiết lập BOM/Routing hiệu lực để phát lệnh SX";
    }
  }

  const tagNote = productionOrderCode
    ? `[⏳ Đang chờ P.SX pha chế (${productionOrderCode} · Đơn NB ${internalOrder.code})]`
    : `[⏳ Đang chờ P.SX pha chế (Đơn NB ${internalOrder.code})]`;
  const cleanedPrevNotes = String(line.notes || "")
    .replace(/\[⏳ Đang chờ P\.SX[^\]]*\]/g, "")
    .trim();
  const mergedNotes = cleanedPrevNotes ? `${cleanedPrevNotes} ${tagNote}`.slice(0, 500) : tagNote;

  // Giữ dòng PR ở trạng thái mở (chưa cộng qty_ordered) với nhãn "⏳ Đang chờ P.SX pha chế (MO...)"
  // để khi P.SX (Anh Sơn) pha xong và nhập kho KHO-KIT, Kho/P.SX bấm "🧪 Cấp từ Kho SX (KHO-KIT)" mới chính thức trừ kho và hoàn tất dòng PR.
  await tx.query("UPDATE purchase.purchase_request_line SET notes = $2 WHERE id = $1", [
    line.id,
    mergedNotes,
  ]);

  return {
    internal_order_code: internalOrder.code,
    production_order_code: productionOrderCode,
    warning: dispatchWarning,
    qty: qtyToProduce,
    item_code: line.item_code,
    to_warehouse: line.target_warehouse_code,
  };
}

const dispatchPrLineToOligoSchema = z.object({
  pr_line_id: z.string().uuid().optional(),
  pr_line_ids: z.array(z.string().uuid()).optional(),
});

function parseOligoSpecFromPrLine(itemCode: string, itemName: string, notes: string | null): {
  seqName: string;
  sequence: string;
  scale_code: string;
  purification: string;
  format: string;
  role: string;
} {
  const rawNotes = String(notes || "");
  const tagMatch = rawNotes.match(/\[OLIGO_SEQ:\s*([^\]]+)\]/i);
  const kv: Record<string, string> = {};
  if (tagMatch) {
    for (const part of tagMatch[1].split("|")) {
      const eqIdx = part.indexOf("=");
      if (eqIdx > 0) {
        const k = part.slice(0, eqIdx).trim().toLowerCase();
        const v = part.slice(eqIdx + 1).trim();
        kv[k] = v;
      }
    }
  }

  const cleanItemName = String(itemName || itemCode || "Oligo-1")
    .replace(/^\[OLIGO\]\s*/i, "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .trim();

  const seqName = kv.name || cleanItemName || itemCode || "Oligo-1";
  let sequence = (kv.seq || kv.sequence || "").trim();
  if (!sequence) {
    const seqInNotes = rawNotes.match(/(?:5['’]?\s*(?:->|→)\s*3['’]?|Trình tự|Seq)\s*[:=]\s*([A-Za-z0-9[\]/+_-]{6,})/i);
    if (seqInNotes) {
      sequence = seqInNotes[1].trim();
    } else {
      const bareSeq = rawNotes.match(/\b([ACGTUacgtu]{10,}|\[[A-Za-z0-9]+\][ACGTURYKMSWBDHVNacgturykmswbdhvn]{8,}\[[A-Za-z0-9]+\])/);
      if (bareSeq) sequence = bareSeq[1].trim();
    }
  }
  if (!sequence) {
    throw invalid(
      `Dòng vật tư "${itemCode} — ${itemName}" chưa có chuỗi trình tự 5'→3' hợp lệ để chuyển Phòng Tổng hợp Oligo.`
    );
  }

  const validScales = ["25NMOL", "50NMOL", "100NMOL", "200NMOL", "250NMOL", "500NMOL", "1000NMOL", "1UMOL"];
  const rawScale = String(kv.scale || "200NMOL").toUpperCase().replace(/\s+/g, "");
  const scale_code = validScales.includes(rawScale) ? rawScale : "200NMOL";

  const validPurifs = ["DESALT", "OPC", "HPLC", "PAGE", "PCR_GEL", "PLASMID_DESALT"];
  const rawPurif = String(kv.purif || kv.purification || "OPC").toUpperCase().trim();
  const purification = validPurifs.includes(rawPurif) ? rawPurif : "OPC";

  const rawFormat = String(kv.format || "LYOPHILIZED").toUpperCase().trim();
  const format = rawFormat.startsWith("LIQUID") || rawFormat.includes("DUNG") ? "LIQUID" : "LYOPHILIZED";

  const rawRole = String(kv.role || "PRIMER").toUpperCase().trim();
  const role = ["PRIMER", "PROBE", "TEMPLATE", "AMPLICON_LINEAR", "AMPLICON_PLASMID", "POSITIVE_CONTROL"].includes(rawRole)
    ? rawRole
    : "PRIMER";

  return { seqName, sequence, scale_code, purification, format, role };
}

async function dispatchSinglePrLineToOligo(tx: Tx, actor: AuthzActor, prLineId: string) {
  const sysActor: AuthzActor = { ...actor, isSystem: true };
  const line = (
    await tx.query(
      `SELECT l.id, l.pr_id, l.item_id, l.uom, l.notes, l.qty::float AS qty_req, (l.qty - l.qty_ordered)::float AS qty_open,
              pr.code AS pr_code, pr.reason, pr.needed_by::text AS needed_by,
              o.name AS requester_org_name, w.code AS target_warehouse_code,
              i.code AS item_code, i.name AS item_name, i.base_uom, i.kd_item_code
         FROM purchase.purchase_request_line l
         JOIN purchase.purchase_request pr ON pr.id = l.pr_id
         JOIN core.org_unit o ON o.id = pr.org_unit_id
         JOIN master.warehouse w ON w.id = pr.target_warehouse_id
         JOIN master.item i ON i.id = l.item_id
        WHERE l.id = $1 FOR UPDATE OF l`,
      [prLineId]
    )
  ).rows[0];
  if (!line) throw notFound("Dòng đề nghị cấp/mua Oligo");

  const spec = parseOligoSpecFromPrLine(line.item_code, line.item_name, line.notes);
  const seqLineText = `${spec.seqName}; ${spec.sequence}; ${spec.scale_code}; ${spec.purification}; ${spec.format}; ${spec.role}`;
  const qtyToProduce = Math.max(1, Number(line.qty_open) || Number(line.qty_req) || 1);

  // Kiểm tra xem PR này đã có Đơn Nội Bộ + Đơn Oligo đang mở tại P-OLIGO chưa để gộp chung vào 1 đơn OL-...
  const existingOligoOrder = (
    await tx.query(
      `SELECT io.id AS internal_order_id, io.code AS internal_order_code, io.org_unit_id,
              oo.id AS oligo_order_id, oo.code AS oligo_order_code
         FROM intake.internal_order io
         JOIN core.org_unit u ON u.id = io.org_unit_id AND u.module_key = 'OLIGO'
         LEFT JOIN oligo.oligo_order oo ON oo.internal_order_id = io.id AND oo.status NOT IN ('CANCELLED', 'COMPLETED', 'DELIVERED')
        WHERE (io.kd_so_code = $1 OR io.kd_po_code = $2) AND io.status <> 'CANCELLED'
        ORDER BY oo.created_at DESC NULLS LAST, io.created_at DESC
        LIMIT 1`,
      [line.pr_code, `PO-${line.pr_code}-OLIGO`]
    )
  ).rows[0];

  let internalOrderCode = "";
  let oligoOrderCode = "";

  if (existingOligoOrder) {
    internalOrderCode = existingOligoOrder.internal_order_code;
    let oligoOrderId = existingOligoOrder.oligo_order_id as string | null;
    oligoOrderCode = existingOligoOrder.oligo_order_code || "";

    if (!oligoOrderId) {
      const reqDate = line.needed_by && /^\d{4}-\d{2}-\d{2}$/.test(line.needed_by) && line.needed_by >= vnToday()
        ? line.needed_by
        : addDays(vnToday(), 7);
      const createdOo = await createOligoOrder(
        tx,
        sysActor,
        {
          org_unit_id: existingOligoOrder.org_unit_id,
          internal_order_id: existingOligoOrder.internal_order_id,
          customer_label: `${line.requester_org_name} (${line.target_warehouse_code})`,
          due_date: reqDate,
          notes: `[Tổng hợp Oligo nội bộ cấp cho ${line.requester_org_name} theo ${line.pr_code}] ${line.reason || ""}`.trim(),
        },
        { trustedSystem: true }
      );
      oligoOrderId = createdOo.id;
      oligoOrderCode = createdOo.code;
    }

    const maxLineNo = Number(
      (
        await tx.query("SELECT COALESCE(max(line_no), 0)::int AS m FROM intake.internal_order_line WHERE order_id = $1", [
          existingOligoOrder.internal_order_id,
        ])
      ).rows[0]?.m ?? 0
    );
    const kdCode = line.kd_item_code || line.item_code;
    await tx.query(
      `INSERT INTO intake.internal_order_line
         (order_id, line_no, kd_line_index, kd_item_code, kd_item_name, kd_unit, item_id, qty, transfer_price)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0)`,
      [
        existingOligoOrder.internal_order_id,
        maxLineNo + 1,
        maxLineNo,
        kdCode,
        line.item_name,
        line.base_uom || line.uom || "Ống",
        line.item_id,
        qtyToProduce,
      ]
    );

    await addSequences(
      tx,
      sysActor,
      oligoOrderId!,
      {
        text: seqLineText,
        defaults: {
          scale_code: spec.scale_code,
          purification: spec.purification as any,
          format: spec.format as any,
          oligo_role: spec.role as any,
          target_pathogen: line.pr_code,
        },
      },
      { trustedSystem: true }
    );
  } else {
    const internalOrder = await createInternalOrderManual(
      tx,
      sysActor,
      {
        target_module: "OLIGO",
        kd_po_code: `PO-${line.pr_code}-OLIGO`,
        kd_so_code: line.pr_code,
        ship_mode: "TO_KD",
        customer_name: `${line.requester_org_name} (${line.target_warehouse_code})`,
        requested_date: line.needed_by || undefined,
        notes: `[Tổng hợp Oligo nội bộ cấp cho ${line.requester_org_name} theo ${line.pr_code}] ${line.reason || ""}`.trim(),
        auto_accept: false,
        lines: [
          {
            item_id: line.item_id,
            qty: qtyToProduce,
            transfer_price: 0,
          },
        ],
        oligo_sequences_text: seqLineText,
      },
      { trustedSystem: true }
    );
    internalOrderCode = internalOrder.code;
    const oo = (
      await tx.query("SELECT code FROM oligo.oligo_order WHERE internal_order_id = $1 ORDER BY created_at DESC LIMIT 1", [
        internalOrder.id,
      ])
    ).rows[0];
    oligoOrderCode = oo?.code || internalOrder.code;
  }

  const tagNote = `[🧬 Đang chờ P.Oligo tổng hợp (${oligoOrderCode} · Đơn NB ${internalOrderCode})]`;
  const cleanedPrevNotes = String(line.notes || "")
    .replace(/\[🧬 Đang chờ P\.Oligo[^\]]*\]/g, "")
    .trim();
  const mergedNotes = cleanedPrevNotes ? `${cleanedPrevNotes} ${tagNote}` : tagNote;

  await tx.query(
    "UPDATE purchase.purchase_request_line SET notes = $2, qty_ordered = GREATEST(qty_ordered, qty) WHERE id = $1",
    [line.id, mergedNotes]
  );

  return {
    pr_id: line.pr_id as string,
    pr_line_id: line.id as string,
    internal_order_code: internalOrderCode,
    oligo_order_code: oligoOrderCode,
    seq_name: spec.seqName,
    sequence: spec.sequence,
    scale_code: spec.scale_code,
    purification: spec.purification,
    qty: qtyToProduce,
    item_code: line.item_code,
    to_warehouse: line.target_warehouse_code,
  };
}

/**
 * Khi dòng đề nghị cấp/mua (PR) là trình tự Primer / Probe / Amplicon (Oligo):
 * Bộ phận Cung ứng bấm 1-Click phân luồng sản xuất nội bộ sang Phòng Tổng hợp Oligo (`P-OLIGO`)
 * để tự động tạo (hoặc gộp vào) Đơn Nội Bộ (`IO-...`) và Đơn Tổng hợp Oligo (`OL-...`).
 * Hỗ trợ cả chuyển từng dòng (`pr_line_id`) hoặc chuyển hàng loạt (`pr_line_ids`).
 */
export async function dispatchPrLineToOligo(tx: Tx, actor: AuthzActor, input: unknown) {
  await authorizeAnywhereOneOf(tx, actor, [
    "purchase.po.manage",
    "purchase.pr.approve",
    "intake.order.view",
    "oligo.order.manage",
  ]);
  const d = parseInput(dispatchPrLineToOligoSchema, input);
  const ids = Array.from(
    new Set([
      ...(d.pr_line_id ? [d.pr_line_id] : []),
      ...(Array.isArray(d.pr_line_ids) ? d.pr_line_ids : []),
    ])
  );
  if (ids.length === 0) {
    throw invalid("Vui lòng chọn ít nhất 1 dòng trình tự Oligo để chuyển Phòng Tổng hợp Oligo.");
  }

  const results = [];
  const prIds = new Set<string>();
  for (const id of ids) {
    const res = await dispatchSinglePrLineToOligo(tx, actor, id);
    results.push(res);
    prIds.add(res.pr_id);
  }

  if (prIds.size > 0) {
    await syncRequestStatus(tx, { ...actor, isSystem: true }, Array.from(prIds));
  }

  const first = results[0];
  return {
    ...first,
    count: results.length,
    dispatched_lines: results,
    oligo_order_codes: Array.from(new Set(results.map((r) => r.oligo_order_code))),
    internal_order_codes: Array.from(new Set(results.map((r) => r.internal_order_code))),
  };
}

const fastTrackPrSchema = z.object({
  pr_id: z.string().uuid(),
  priority: z.enum(["URGENT", "HIGH", "NORMAL"]).optional(),
});

export async function fastTrackApprovePr(tx: Tx, actor: AuthzActor, input: unknown) {
  await authorizeAnywhere(tx, actor, "purchase.pr.approve");
  await ensureSupplyChainSchema(tx);
  const d = parseInput(fastTrackPrSchema, input);
  let pr = (await tx.query("SELECT * FROM purchase.purchase_request WHERE id = $1 FOR UPDATE", [d.pr_id])).rows[0];
  if (!pr) throw notFound("Đề nghị mua (PR)");

  if (d.priority) {
    await tx.query("UPDATE purchase.purchase_request SET priority = $2 WHERE id = $1", [pr.id, d.priority]);
  }
  if (pr.status === "DRAFT") {
    pr = await runTransition(tx, prMachine, actor, { id: pr.id, action: "submit", expectedVersion: pr.version });
  }
  if (pr.status === "SUBMITTED") {
    if (pr.requires_bod) {
      pr = await runTransition(tx, prMachine, actor, { id: pr.id, action: "escalate", expectedVersion: pr.version });
    } else {
      pr = await runTransition(tx, prMachine, actor, { id: pr.id, action: "approve", expectedVersion: pr.version });
    }
  }
  return pr;
}

const directReplenishPoSchema = z.object({
  item_id: z.string().uuid(),
  qty: z.coerce.number().positive(),
  unit_price: z.coerce.number().min(0).default(200000),
  supplier_id: z.string().uuid().optional().nullable(),
  priority: z.enum(["URGENT", "HIGH", "NORMAL"]).default("HIGH"),
  issue_immediately: z.boolean().default(true),
});

export async function createDirectReplenishmentPo(tx: Tx, actor: AuthzActor, input: unknown) {
  await authorizeAnywhere(tx, actor, "purchase.po.manage");
  await ensureSupplyChainSchema(tx);
  const d = parseInput(directReplenishPoSchema, input);

  const khoTong = (await tx.query("SELECT id, code, owner_org_unit_id FROM master.warehouse WHERE code = 'KHO-TONG' AND status = 'ACTIVE' LIMIT 1")).rows[0];
  if (!khoTong) throw notFound("Kho Trung Tâm KHO-TONG");

  const item = (await tx.query("SELECT id, code, name, base_uom FROM master.item WHERE id = $1", [d.item_id])).rows[0];
  if (!item) throw notFound("Vật tư");

  const supplier = d.supplier_id
    ? (await tx.query("SELECT id, code, name, lead_time_days FROM master.partner WHERE id = $1", [d.supplier_id])).rows[0]
    : (await tx.query("SELECT id, code, name, lead_time_days FROM master.partner WHERE is_supplier = true AND status = 'ACTIVE' ORDER BY code LIMIT 1")).rows[0];
  if (!supplier) throw invalid("Chưa có Nhà cung cấp hoạt động trong danh mục.");

  const pr = await createRequest(tx, actor, {
    org_unit_id: khoTong.owner_org_unit_id,
    target_warehouse_id: khoTong.id,
    reason: `[MRP Auto-Replenishment] Bù tồn kho an toàn cho ${item.code} — ${item.name}`,
    lines: [{ item_id: item.id, qty: d.qty, uom: item.base_uom, est_price: d.unit_price }],
  });
  await tx.query("UPDATE purchase.purchase_request SET priority = $2 WHERE id = $1", [pr.id, d.priority]);
  let currentPr = await runTransition(tx, prMachine, actor, { id: pr.id, action: "submit", expectedVersion: pr.version });

  // Strict SoD & RBAC: An actor cannot self-approve their own PR (requester_id === actor.userId) or bypass BOD approval.
  if (
    currentPr.requester_id !== actor.userId &&
    (await hasFactoryPermission(tx, actor, "purchase.pr.approve", currentPr.org_unit_id))
  ) {
    if (currentPr.requires_bod) {
      currentPr = await runTransition(tx, prMachine, actor, { id: pr.id, action: "escalate", expectedVersion: currentPr.version });
    } else {
      currentPr = await runTransition(tx, prMachine, actor, { id: pr.id, action: "approve", expectedVersion: currentPr.version });
    }
  }

  if (currentPr.status !== "APPROVED") {
    return { pr_code: currentPr.code, pr: currentPr, po: null, pending_approval: true };
  }

  const prLine = (await tx.query("SELECT id FROM purchase.purchase_request_line WHERE pr_id = $1 LIMIT 1", [currentPr.id])).rows[0];
  const po = await createOrder(tx, actor, {
    supplier_id: supplier.id,
    expected_date: vnToday(),
    payment_terms: "Chuyển khoản 30 ngày (Hợp đồng khung ASL)",
    lines: [{ pr_line_id: prLine.id, qty: d.qty, unit_price: d.unit_price, vat_rate: 8 }],
  });

  if (d.issue_immediately && (await hasFactoryPermission(tx, actor, "purchase.po.manage"))) {
    const issued = await runTransition(tx, poMachine, actor, { id: po.id, action: "issue", expectedVersion: po.version });
    return { pr_code: currentPr.code, pr: currentPr, po: issued };
  }
  return { pr_code: currentPr.code, pr: currentPr, po };
}

const updateSupplierAslSchema = z.object({
  partner_id: z.string().uuid(),
  asl_status: z.enum(["APPROVED", "CONDITIONAL", "DISQUALIFIED"]),
  lead_time_days: z.coerce.number().int().min(1).max(180).default(7),
  category_domain: z.enum(["BIOCHEM", "PACKAGING", "ELECTRONICS", "SUBCONTRACT"]).default("BIOCHEM"),
});

export async function updateSupplierAsl(tx: Tx, actor: AuthzActor, input: unknown) {
  await authorizeAnywhere(tx, actor, "purchase.po.manage");
  await ensureSupplyChainSchema(tx);
  const d = parseInput(updateSupplierAslSchema, input);
  const upd = (
    await tx.query(
      `UPDATE master.partner
          SET asl_status = $2, lead_time_days = $3, category_domain = $4, updated_at = now(), updated_by = $5
        WHERE id = $1 RETURNING *`,
      [d.partner_id, d.asl_status, d.lead_time_days, d.category_domain, actor.userId]
    )
  ).rows[0];
  if (!upd) throw notFound("Nhà cung cấp");
  return upd;
}

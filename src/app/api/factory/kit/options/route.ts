import { authorizeAnywhere, hasFactoryPermission } from "@/factory/core/authz";
import { factoryRoute, queryObject } from "@/factory/http";
import { ensureKitBomRoutingAndIfuSchema, listCustomStepFunctions, listKitCatalogItems } from "@/factory/kit/bomRouting";
import { listDepartmentStaffForKitAndQa } from "@/factory/kit/ordersEbr";
import { ensureDepartmentEquipmentSeed, syncOverdueCalibrationAssets } from "@/factory/asset/service";
import { ensureInternalOrderLineKitSpecColumns } from "@/factory/intake/kdEvents";
import { syncPortalCatalogToFactoryItems } from "@/factory/portalCatalogSync";
import "@/factory/kit/permissions";

export const GET = factoryRoute(async (tx, { actor, url }) => {
  await authorizeAnywhere(tx, actor, "kit.view");
  await ensureKitBomRoutingAndIfuSchema(tx);
  await ensureInternalOrderLineKitSpecColumns(tx);
  await ensureDepartmentEquipmentSeed(tx);
  await syncOverdueCalibrationAssets(tx);
  await syncPortalCatalogToFactoryItems(tx);

  const qObj = queryObject(url);
  if (qObj.items_only === "1" || qObj.items_only === "true") {
    const items = await listKitCatalogItems(tx, {
      q: typeof qObj.q === "string" ? qObj.q : null,
      limit: Number(qObj.limit) || 300,
    });
    return { items };
  }

  const allUnits = (
    await tx.query(
      "SELECT id, code, name, unit_type FROM core.org_unit WHERE status = 'ACTIVE' ORDER BY CASE WHEN code = 'P-KIT' THEN 0 ELSE 1 END, code"
    )
  ).rows;
  const units = [];
  for (const u of allUnits) {
    if (await hasFactoryPermission(tx, actor, "kit.view", u.id)) units.push(u);
  }
  const warehouses = (
    await tx.query(
      "SELECT id, code, name, owner_org_unit_id FROM master.warehouse WHERE status = 'ACTIVE' ORDER BY CASE WHEN code = 'KHO-KIT' THEN 0 ELSE 1 END, code"
    )
  ).rows;
  const items = await listKitCatalogItems(tx);
  const assets = (
    await tx.query(
      `SELECT a.id, a.code, a.name, a.asset_type, a.status,
              a.next_calibration_due::text AS next_calibration_due,
              a.location, a.equipment_category, a.model, a.serial_no,
              o.code AS owner_code, o.name AS owner_name
         FROM asset.asset a
         LEFT JOIN core.org_unit o ON o.id = a.owner_org_unit_id
        WHERE a.status <> 'RETIRED'
        ORDER BY CASE WHEN o.code = 'P-KIT' THEN 0 WHEN o.code = 'P-QA' THEN 1 ELSE 2 END, a.code
        LIMIT 500`
    )
  ).rows;
  const lots = (
    await tx.query(
      `SELECT l.id, l.code, l.status, l.expiry_date::text AS expiry_date, i.code AS item_code, i.name AS item_name, i.item_type
         FROM inv.lot l JOIN master.item i ON i.id = l.item_id
        ORDER BY l.created_at DESC LIMIT 300`
    )
  ).rows;

  const po_lines = (
    await tx.query(
      `SELECT l.id AS line_id, l.order_id, l.item_id,
              COALESCE(i.code, l.kd_item_code) AS item_code,
              COALESCE(i.name, l.kd_item_name) AS description,
              l.qty::float AS qty_ordered, l.qty_delivered::float AS qty_delivered,
              COALESCE(i.base_uom, l.kd_unit, 'kit') AS uom,
              l.supply_form, l.tube_code, l.accessory_set, l.specification, l.line_notes,
              io.code AS internal_order_code, io.kd_po_code, io.requested_date::text AS requested_date, io.status AS order_status
         FROM intake.internal_order_line l
         JOIN intake.internal_order io ON io.id = l.order_id
         JOIN core.org_unit u ON u.id = io.org_unit_id
         LEFT JOIN master.item i ON i.id = l.item_id
        WHERE u.code = 'P-KIT'
          AND io.status NOT IN ('REJECTED', 'CANCELLED', 'CLOSED')
        ORDER BY io.created_at DESC LIMIT 100`
    )
  ).rows;

  const { kit_staff, qa_staff } = await listDepartmentStaffForKitAndQa(tx);

  const effective_boms = (
    await tx.query(
      `SELECT b.id, b.code, b.name, b.product_item_id, b.routing_id, b.bom_version,
              coalesce(b.bom_type, CASE WHEN i.item_type = 'SEMI_FINISHED' THEN 'semi_finished' ELSE 'finished_good' END) AS bom_type,
              coalesce(b.bom_category, 'PCR Kit') AS bom_category,
              coalesce(b.variant_code, 'BASE') AS variant_code,
              coalesce(b.supply_form, 'NO_SPLIT_NO_IC') AS supply_form,
              b.tests_per_kit, b.qc_retention_qty::float AS qc_retention_qty, b.status,
              i.code AS product_code, i.name AS product_name,
              tb.pcr_tube_qty, tb.pcr_tube_qty_aliquoted
         FROM kit.bom b
         JOIN master.item i ON i.id = b.product_item_id
         LEFT JOIN LATERAL (
           SELECT bl.qty_per_base::float AS pcr_tube_qty,
                  bl.qty_per_base_aliquoted::float AS pcr_tube_qty_aliquoted
             FROM kit.bom_line bl
             JOIN master.item it ON it.id = bl.component_item_id
            WHERE bl.bom_id = b.id
              AND (
                bl.component_role = 'PCR_TUBE_STRIP'
                OR upper(it.code) LIKE 'VT-TUBE-%'
                OR upper(it.code) ~ '^(VT-TUBE-|TUBE-)?(T02|T01|S02|S01|LQ02|MIC|R01|LP02)$'
              )
            ORDER BY CASE WHEN bl.component_role = 'PCR_TUBE_STRIP' THEN 0 ELSE 1 END, bl.line_no ASC
            LIMIT 1
         ) tb ON true
        WHERE b.status IN ('EFFECTIVE', 'DRAFT')
        ORDER BY CASE WHEN b.status = 'EFFECTIVE' THEN 0 ELSE 1 END, i.code ASC, b.variant_code ASC, b.bom_version DESC
        LIMIT 500`
    )
  ).rows;

  const custom_step_functions = await listCustomStepFunctions(tx);

  return { units, warehouses, items, assets, lots, po_lines, kit_staff, qa_staff, effective_boms, custom_step_functions };
});

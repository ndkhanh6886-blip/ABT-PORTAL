import { authorizeAnywhere, hasFactoryPermission } from "@/factory/core/authz";
import { ensureOutsourceBomItemsSynced, listTechPartsInventory } from "@/factory/device/models";
import { ensurePartnerContactColumns } from "@/factory/device/subcontract";
import { factoryRoute } from "@/factory/http";

export const GET = factoryRoute(async (tx, { actor }) => {
  await authorizeAnywhere(tx, actor, "device.view");
  await ensurePartnerContactColumns(tx);
  await ensureOutsourceBomItemsSynced(tx);
  const partsInventory = await listTechPartsInventory(tx, actor);
  const allUnits = (
    await tx.query("SELECT id, code, name, unit_type FROM core.org_unit WHERE status = 'ACTIVE' ORDER BY code")
  ).rows;
  const units = [];
  for (const u of allUnits) {
    if (await hasFactoryPermission(tx, actor, "device.view", u.id)) units.push(u);
  }
  const warehouses = (
    await tx.query("SELECT id, code, name, owner_org_unit_id FROM master.warehouse WHERE status = 'ACTIVE' ORDER BY code")
  ).rows;
  const items = (
    await tx.query(
      `SELECT i.id,
              i.code,
              COALESCE(
                (SELECT sp.name
                   FROM device.subcontract_part sp
                  WHERE sp.item_id = i.id AND sp.status = 'ACTIVE'
                  ORDER BY sp.updated_at DESC NULLS LAST, sp.created_at DESC
                  LIMIT 1),
                (SELECT b->>'partName'
                   FROM device.device_model dm,
                        jsonb_array_elements(CASE WHEN jsonb_typeof(dm.bom_json) = 'array' THEN dm.bom_json ELSE '[]'::jsonb END) b
                  WHERE upper(b->>'partCode') = upper(i.code)
                    AND COALESCE(b->>'partName', '') <> ''
                  ORDER BY (upper(COALESCE(b->>'sourceType', '')) IN ('OUTSOURCE', 'SUBCONTRACT')) DESC,
                           dm.updated_at DESC NULLS LAST
                  LIMIT 1),
                i.name
              ) AS name,
              i.item_type,
              i.base_uom,
              i.tracking,
              EXISTS(SELECT 1 FROM device.subcontract_part sp WHERE sp.item_id = i.id AND sp.status = 'ACTIVE') AS is_subcontract_item,
              EXISTS(SELECT 1 FROM device.model_bom_line mbl WHERE mbl.component_item_id = i.id AND mbl.source_type = 'SUBCONTRACT') AS is_bom_subcontract,
              EXISTS(SELECT 1 FROM device.model_bom_line mbl WHERE mbl.component_item_id = i.id) AS is_in_device_bom
         FROM master.item i
        WHERE i.status = 'ACTIVE'
        ORDER BY
          EXISTS(SELECT 1 FROM device.subcontract_part sp WHERE sp.item_id = i.id AND sp.status = 'ACTIVE') DESC,
          EXISTS(SELECT 1 FROM device.model_bom_line mbl WHERE mbl.component_item_id = i.id AND mbl.source_type = 'SUBCONTRACT') DESC,
          EXISTS(SELECT 1 FROM device.model_bom_line mbl WHERE mbl.component_item_id = i.id) DESC,
          (i.item_type IN ('COMPONENT', 'SPARE_PART', 'SUBASSEMBLY', 'DEVICE')) DESC,
          i.code ASC
        LIMIT 3000`
    )
  ).rows;
  let vendors: any[];
  await tx.query("SAVEPOINT sp_device_vendors");
  try {
    vendors = (
      await tx.query(
        `SELECT p.id, p.code, p.name, p.tax_code, p.address, p.is_subcontractor,
                COALESCE(p.contact_name, pc.name) AS contact_name,
                COALESCE(p.phone, pc.phone) AS phone,
                COALESCE(p.email, pc.email) AS email
           FROM master.partner p
           LEFT JOIN LATERAL (
             SELECT name, phone, email
               FROM master.partner_contact
              WHERE partner_id = p.id AND status = 'ACTIVE'
              ORDER BY id DESC
              LIMIT 1
           ) pc ON true
          WHERE p.is_subcontractor = true AND p.status = 'ACTIVE'
          ORDER BY p.name LIMIT 300`
      )
    ).rows;
    await tx.query("RELEASE SAVEPOINT sp_device_vendors");
  } catch {
    await tx.query("ROLLBACK TO SAVEPOINT sp_device_vendors");
    vendors = (
      await tx.query(
        `SELECT p.id, p.code, p.name, p.tax_code, p.address, p.is_subcontractor,
                pc.name AS contact_name, pc.phone, pc.email
           FROM master.partner p
           LEFT JOIN LATERAL (
             SELECT name, phone, email
               FROM master.partner_contact
              WHERE partner_id = p.id AND status = 'ACTIVE'
              ORDER BY id DESC
              LIMIT 1
           ) pc ON true
          WHERE p.is_subcontractor = true AND p.status = 'ACTIVE'
          ORDER BY p.name LIMIT 300`
      )
    ).rows;
  }
  const serialUnits = (
    await tx.query(
      `SELECT du.id, du.serial_no, du.status, du.customer_name, du.warranty_end::text AS warranty_end,
              m.code AS model_code, m.name AS model_name, o.org_unit_id
         FROM device.device_unit du
         JOIN device.device_model m ON m.id = du.model_id
         JOIN device.device_order o ON o.id = du.order_id
        ORDER BY du.serial_no DESC LIMIT 300`
    )
  ).rows;
  return { units, warehouses, items, vendors, serial_units: serialUnits, parts_inventory: partsInventory };
});

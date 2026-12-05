import type { Tx } from "../core/db";
import { normalizeExcelDateToISO } from "../../backend/services/dates";
import { writeAudit } from "../core/audit";
import { authorizeAnywhere, authorizeAnywhereOneOf, registerPermissions, type AuthzActor } from "../core/authz";
import { nextNumber } from "../core/numbering";
import { runTransition } from "../core/stateMachine";
import { createStockDocument, stockDocumentMachine } from "../inv/documents";
import { isDiscreteUomCode, isPlaceholderUom, normalizeUomAlias } from "../master/service";
import { saveMethod, saveWorkflow, type StepField } from "../oligo/postSop";
import { ensureKitBomRoutingAndIfuSchema } from "../kit/bomRouting";
import { listDepartmentStaffForKitAndQa, matchDepartmentStaffName } from "../kit/ordersEbr";
import { normalizeFormulaOutputItems, normalizePrepDeptScope } from "../prep/service";
import { ensureQaOpsSchema } from "../qms/qaOps";
import { syncDeviceModelsWithSpecItems } from "../qms/specs";
import { ensureRdProjectOpsSchema } from "../rd/projectOps";
import "../master/permissions";
import "../inv/permissions";
import "../asset/service";
import "../kit/permissions";
import "../prep/service";
import "../device/permissions";
import "../qms/permissions";
import "../rd/permissions";

registerPermissions([
  { code: "inv.receipt.manage", description: "Nhập kho / khởi tạo số dư lô tồn kho từ biểu mẫu Excel" },
]);

let importSchemaEnsured = false;

export async function ensureExcelImportSchema(_tx: Tx): Promise<void> {
  if (importSchemaEnsured) return;
  importSchemaEnsured = true;
}

function normStr(v: unknown, fallback = ""): string {
  if (v === null || v === undefined) return fallback;
  return String(v)
    .replace(/[\u00A0\u200B-\u200D\uFEFF]/g, " ")
    .trim()
    .normalize("NFC");
}

function normCode(v: unknown, fallback = ""): string {
  const raw = normStr(v, fallback)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toUpperCase();
  return raw.slice(0, 40);
}

function normNum(v: unknown, fallback = 0): number {
  if (v === null || v === undefined || v === "") return fallback;
  const cleaned = String(v).replace(/,/g, "").trim();
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

function normDate(v: unknown): string | null {
  const s = normStr(v);
  if (!s) return null;
  const iso = normalizeExcelDateToISO(s, "");
  if (iso) return iso;
  const dt = new Date(s);
  if (!Number.isNaN(dt.getTime())) {
    return dt.toISOString().slice(0, 10);
  }
  return null;
}

async function ensureUomExists(
  tx: Tx,
  rawUom: string,
  uomCache?: Map<string, string>,
  fallback = "pcs"
): Promise<string> {
  const effectiveRaw = isPlaceholderUom(rawUom) ? fallback : rawUom;
  const code = normalizeUomAlias(effectiveRaw).slice(0, 12) || fallback;
  const key = code.toLowerCase();
  if (uomCache?.has(key)) return uomCache.get(key)!;
  const found = (
    await tx.query("SELECT code FROM master.uom WHERE lower(code) = lower($1) ORDER BY (code = $1) DESC LIMIT 1", [code])
  ).rows[0];
  if (found) {
    const resolved = found.code as string;
    uomCache?.set(key, resolved);
    return resolved;
  }
  const dim = /^(ml|µl|ul|l|lít|lit)$/i.test(code)
    ? "VOLUME"
    : /^(g|mg|kg|µg|ug|gam)$/i.test(code)
      ? "MASS"
      : "COUNT";
  await tx.query(
    `INSERT INTO master.uom (code, name, dimension, status)
     VALUES ($1, $2, $3, 'ACTIVE')
     ON CONFLICT (code) DO NOTHING`,
    [code, code, dim]
  );
  uomCache?.set(key, code);
  return code;
}

function mapStorageCondition(raw: string): "RT" | "2-8" | "-20" | "-80" {
  const s = raw.toUpperCase();
  if (s.includes("-80")) return "-80";
  if (s.includes("-20")) return "-20";
  if (s.includes("2-8") || s.includes("2–8") || s.includes("4C") || s.includes("LANH")) return "2-8";
  return "RT";
}

function stripViAccents(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

function parseBoolFlag(val: unknown, fallback = false): boolean {
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return val !== 0;
  const s = stripViAccents(normStr(val)).toLowerCase();
  if (!s) return fallback;
  if (["1", "true", "yes", "y", "co", "x", "bat buoc"].includes(s)) return true;
  if (["0", "false", "no", "n", "khong", "tuy chon", "optional"].includes(s)) return false;
  return fallback;
}

function extractStockQty(r: Record<string, unknown>): number {
  const statusStr = normStr(r.status ?? r["Trạng thái"] ?? r["Trạng Thái"]).toLowerCase();
  if (statusStr.includes("đã hết") || statusStr.includes("da het") || statusStr === "discarded") {
    return 0;
  }
  const directRaw =
    r.qty_on_hand ??
    r.qty ??
    r.total_qty ??
    r["Số lượng tồn"] ??
    r["Số Lượng Tồn"] ??
    r["Số lượng tồn kho"];
  if (directRaw !== undefined && directRaw !== null && String(directRaw).trim() !== "") {
    return Math.max(0, normNum(directRaw, 0));
  }
  const unitQtyRaw = r.quantity ?? r["Lượng / chai"] ?? r["Dung tích chai"];
  const bottlesRaw = r.bottles_count ?? r["Số chai"] ?? r["Số chai / lọ"] ?? r["Số lượng chai"];
  if (unitQtyRaw !== undefined && unitQtyRaw !== null && String(unitQtyRaw).trim() !== "") {
    const unitQty = Math.max(0, normNum(unitQtyRaw, 0));
    const bottles =
      bottlesRaw !== undefined && bottlesRaw !== null && String(bottlesRaw).trim() !== ""
        ? Math.max(1, normNum(bottlesRaw, 1))
        : 1;
    return Math.round(unitQty * bottles * 1e6) / 1e6;
  }
  return 0;
}

function toMethodFieldKey(raw: string, fallbackIndex: number, usedKeys: Set<string>): string {
  const clean = stripViAccents(raw)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  let base = /^[a-z]/.test(clean) ? clean : clean ? `f_${clean}` : `field_${fallbackIndex + 1}`;
  base = base.slice(0, 34);
  let candidate = base;
  let seq = 2;
  while (usedKeys.has(candidate)) {
    const suffix = `_${seq++}`;
    candidate = `${base.slice(0, 40 - suffix.length)}${suffix}`;
  }
  usedKeys.add(candidate);
  return candidate;
}

function mapItemType(raw: string): string {
  const s = stripViAccents(raw).toUpperCase().trim();
  const valid = [
    "RAW_MATERIAL",
    "REAGENT",
    "CONSUMABLE",
    "COMPONENT",
    "SEMI_FINISHED",
    "FINISHED_KIT",
    "DEVICE",
    "OLIGO_SERVICE",
    "SPARE_PART",
  ];
  if (valid.includes(s)) return s;
  if (s.includes("KIT") || s.includes("THANH PHAM")) return "FINISHED_KIT";
  if (s.includes("BAN THANH PHAM") || s.includes("BTP") || s.includes("SEMI")) return "SEMI_FINISHED";
  if (
    s.includes("HOA CHAT") ||
    s.includes("REAGENT") ||
    s.includes("ENZYME") ||
    s.includes("AMIDITE") ||
    s.includes("SOLVENT") ||
    s.includes("DUNG MOI") ||
    s.includes("CPG")
  ) {
    return "REAGENT";
  }
  if (
    s.includes("TIEU HAO") ||
    s.includes("ONG") ||
    s.includes("HOP") ||
    s.includes("BAO BI") ||
    s.includes("PACKAGING") ||
    s.includes("COT") ||
    s.includes("CARTRIDGE")
  ) {
    return "CONSUMABLE";
  }
  if (s.includes("LINH KIEN") || s.includes("COMPONENT")) return "COMPONENT";
  if (s.includes("THIET BI") || s.includes("MAY")) return "DEVICE";
  return "RAW_MATERIAL";
}

const CONSUMABLE_FIELD_TYPES = ["VAT TU", "VATTU", "VAT TU TIEU HAO", "CONSUMABLE", "MATERIAL", "NVL", "VT"];
function isConsumableFieldType(rawType: string): boolean {
  return CONSUMABLE_FIELD_TYPES.includes(stripViAccents(rawType).toUpperCase().trim());
}

function mapMethodFieldType(rawType: string, hasReagentCode: boolean): StepField["type"] {
  const t = stripViAccents(rawType).toUpperCase().trim();
  if (!t && hasReagentCode) return "REAGENT";
  if (["NUMBER", "SO", "NUMERIC", "FLOAT", "INT"].includes(t)) return "NUMBER";
  if (["TEXT", "CHU", "STRING", "NOTE", "GHI CHU"].includes(t)) return "TEXT";
  if (["EQUIPMENT", "THIET BI", "MAY", "ASSET"].includes(t)) return "EQUIPMENT";
  if (["REAGENT", "HOA CHAT", "CHEMICAL", "DUNG DICH", "DUNG MOI"].includes(t)) return "REAGENT";
  // Vật tư tiêu hao (tube, đầu côn, màng lọc, cột desalt dùng 1 lần...): trừ kho giống hóa chất
  if (isConsumableFieldType(t)) return "REAGENT";
  if (["COLUMN", "COT", "HPLC COLUMN", "COT HPLC"].includes(t)) return "COLUMN";
  return hasReagentCode ? "REAGENT" : "NUMBER";
}

function resolveMethodStepKind(rawKind: string, category: string): "STANDARD" | "QUANTIFICATION" {
  const k = stripViAccents(rawKind).toUpperCase().trim();
  const c = stripViAccents(category).toUpperCase().trim();
  if (k === "QUANTIFICATION" || k.includes("DINH LUONG") || k.includes("DO OD")) return "QUANTIFICATION";
  if (!k && (c === "DO OD" || c.includes("QUANTIFICATION"))) return "QUANTIFICATION";
  return "STANDARD";
}

function parsePurificationList(raw: unknown): ("DESALT" | "OPC" | "HPLC" | "PAGE")[] {
  const s = stripViAccents(normStr(raw)).toUpperCase();
  if (!s) return [];
  const tokens = s.split(/[,;|/\s]+/).filter(Boolean);
  const out = new Set<"DESALT" | "OPC" | "HPLC" | "PAGE">();
  for (const tok of tokens) {
    if (tok === "DESALT" || tok === "DESALTED") out.add("DESALT");
    else if (tok === "OPC" || tok === "CARTRIDGE") out.add("OPC");
    else if (tok === "HPLC" || tok === "RP-HPLC") out.add("HPLC");
    else if (tok === "PAGE") out.add("PAGE");
  }
  return [...out];
}

async function ensureItemByCode(
  tx: Tx,
  actor: AuthzActor,
  params: {
    code: string;
    name: string;
    item_type?: string;
    base_uom?: string;
    storage_condition?: string;
    shelf_life_days?: number | null;
    min_stock?: number;
    notes?: string | null;
    preserve_existing_name?: boolean;
  },
  uomCache?: Map<string, string>
): Promise<{ id: string; code: string; base_uom: string; tracking: string; created: boolean }> {
  const code = normCode(params.code);
  const hasExplicitValidUom = Boolean(params.base_uom && !isPlaceholderUom(params.base_uom));
  const uom = await ensureUomExists(tx, params.base_uom || "pcs", uomCache, "pcs");
  const itemType = mapItemType(params.item_type || "RAW_MATERIAL");
  const storage = mapStorageCondition(params.storage_condition || "RT");
  const existing = (
    await tx.query("SELECT id, code, name, base_uom, tracking, item_type FROM master.item WHERE upper(code) = upper($1) LIMIT 1", [code])
  ).rows[0];

  if (existing) {
    const shouldHealUom = isPlaceholderUom(existing.base_uom) && hasExplicitValidUom;
    const healedUom = shouldHealUom ? uom : (existing.base_uom as string);
    const isIntegerUom = existing.tracking === "SERIAL" || isDiscreteUomCode(healedUom);
    const shouldUpgradeType =
      ["FINISHED_KIT", "SEMI_FINISHED", "DEVICE"].includes(itemType) ||
      (existing.item_type === "RAW_MATERIAL" && itemType !== "RAW_MATERIAL");
    const nextItemType = shouldUpgradeType ? itemType : (existing.item_type as string);
    const incomingName = (params.name || "").trim();
    const existingName = String(existing.name || "").trim();
    const existingHasMeaningfulName = Boolean(existingName && existingName.toUpperCase() !== code.toUpperCase());
    const incomingIsCodePlaceholder = !incomingName || incomingName.toUpperCase() === code.toUpperCase();
    const nextName =
      (params.preserve_existing_name && existingHasMeaningfulName) || (incomingIsCodePlaceholder && existingHasMeaningfulName)
        ? existingName
        : incomingName || existingName || code;
    await tx.query(
      `UPDATE master.item
          SET name = COALESCE(NULLIF($2, ''), name),
              storage_condition = $3,
              shelf_life_days = COALESCE($4, shelf_life_days),
              min_stock = COALESCE($5, min_stock),
              notes = COALESCE(NULLIF($6, ''), notes),
              base_uom = CASE WHEN $8 THEN $9 ELSE base_uom END,
              is_integer_uom = $11,
              item_type = $10,
              is_manufacturable = CASE WHEN $10 IN ('FINISHED_KIT', 'SEMI_FINISHED', 'DEVICE') THEN true ELSE is_manufacturable END,
              updated_at = now(),
              updated_by = $7
        WHERE id = $1`,
      [
        existing.id,
        nextName,
        storage,
        params.shelf_life_days && params.shelf_life_days > 0 ? params.shelf_life_days : null,
        Math.max(0, params.min_stock ?? 0),
        params.notes ?? null,
        actor.userId,
        shouldHealUom,
        uom,
        nextItemType,
        isIntegerUom,
      ]
    );
    if (shouldHealUom && existing.base_uom !== uom) {
      await tx.query("UPDATE inv.stock_document_line SET uom = $2 WHERE item_id = $1 AND uom = $3", [
        existing.id,
        uom,
        existing.base_uom,
      ]);
    }
    return { id: existing.id, code: existing.code, base_uom: healedUom, tracking: existing.tracking, created: false };
  }

  const inserted = (
    await tx.query(
      `INSERT INTO master.item (
         code, name, item_type, base_uom, tracking, storage_condition,
         shelf_life_days, min_stock, receipt_qc_required, is_purchasable,
         is_manufacturable, notes, status, created_by, updated_by
       ) VALUES ($1, $2, $3, $4, 'LOT', $5, $6, $7, true, true, $8, $9, 'ACTIVE', $10, $10)
       RETURNING id, code, base_uom, tracking`,
      [
        code,
        params.name || code,
        itemType,
        uom,
        storage,
        Math.max(1, params.shelf_life_days || 365),
        Math.max(0, params.min_stock || 0),
        ["FINISHED_KIT", "SEMI_FINISHED", "DEVICE"].includes(itemType),
        params.notes ?? null,
        actor.userId,
      ]
    )
  ).rows[0];

  return { id: inserted.id, code: inserted.code, base_uom: inserted.base_uom, tracking: inserted.tracking, created: true };
}

async function resolveOrgUnitId(tx: Tx, deptCodeOrNull?: string | null, orgCache?: Map<string, string>): Promise<string> {
  const code = normStr(deptCodeOrNull).toUpperCase();
  const cacheKey = code || "__DEFAULT__";
  if (orgCache?.has(cacheKey)) return orgCache.get(cacheKey)!;
  if (code) {
    const found = (await tx.query("SELECT id FROM core.org_unit WHERE upper(code) = $1 LIMIT 1", [code])).rows[0];
    if (found) {
      orgCache?.set(cacheKey, found.id as string);
      return found.id as string;
    }
  }
  const fallback = (await tx.query("SELECT id FROM core.org_unit WHERE status = 'ACTIVE' ORDER BY code LIMIT 1")).rows[0];
  const resolved = fallback?.id as string;
  if (resolved) orgCache?.set(cacheKey, resolved);
  return resolved;
}

async function resolveWarehouseAndLocation(
  tx: Tx,
  actor: AuthzActor,
  warehouseCode?: string | null,
  deptCode?: string | null,
  preferQuarantine = true,
  whLocCache?: Map<string, { warehouse_id: string; location_id: string }>,
  orgCache?: Map<string, string>
): Promise<{ warehouse_id: string; location_id: string }> {
  const whCode = normStr(warehouseCode).toUpperCase();
  const cacheKey = `${whCode}|${normStr(deptCode).toUpperCase()}|${preferQuarantine ? "Q" : "M"}`;
  if (whLocCache?.has(cacheKey)) return whLocCache.get(cacheKey)!;

  let wh = whCode
    ? (await tx.query("SELECT id, code FROM master.warehouse WHERE upper(code) = $1 LIMIT 1", [whCode])).rows[0]
    : null;
  if (!wh && deptCode) {
    const orgId = await resolveOrgUnitId(tx, deptCode, orgCache);
    wh = (await tx.query("SELECT id, code FROM master.warehouse WHERE owner_org_unit_id = $1 LIMIT 1", [orgId])).rows[0];
  }
  if (!wh) {
    wh = (await tx.query("SELECT id, code FROM master.warehouse WHERE status = 'ACTIVE' ORDER BY code LIMIT 1")).rows[0];
  }
  if (!wh) {
    const orgId = await resolveOrgUnitId(tx, deptCode, orgCache);
    wh = (
      await tx.query(
        `INSERT INTO master.warehouse (code, name, owner_org_unit_id, purpose, access_mode, status, created_by, updated_by)
         VALUES ('KHO-TONG', 'Kho Tổng Nhà Máy ABT', $1, 'RAW', 'SHARED_READ', 'ACTIVE', $2, $2)
         RETURNING id, code`,
        [orgId, actor.userId]
      )
    ).rows[0];
  }

  let loc = (
    await tx.query(
      "SELECT id FROM master.location WHERE warehouse_id = $1 AND is_quarantine = $2 AND status = 'ACTIVE' ORDER BY code LIMIT 1",
      [wh.id, preferQuarantine]
    )
  ).rows[0];

  if (!loc) {
    loc = (
      await tx.query(
        `INSERT INTO master.location (warehouse_id, code, name, temperature_condition, is_quarantine, status, created_by, updated_by)
         VALUES ($1, $2, $3, 'RT', $4, 'ACTIVE', $5, $5)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [
          wh.id,
          preferQuarantine ? `${wh.code}-BT` : `${wh.code}-MAIN`,
          preferQuarantine ? `Khu biệt trữ chờ QC ${wh.code}` : `Vị trí chính ${wh.code}`,
          preferQuarantine,
          actor.userId,
        ]
      )
    ).rows[0];
    if (!loc) {
      loc = (await tx.query("SELECT id FROM master.location WHERE warehouse_id = $1 LIMIT 1", [wh.id])).rows[0];
    }
  }

  const res = { warehouse_id: wh.id as string, location_id: loc.id as string };
  whLocCache?.set(cacheKey, res);
  return res;
}

export async function getExcelImportOverview(tx: Tx, _actor: AuthzActor) {
  await ensureExcelImportSchema(tx);
  await ensureKitBomRoutingAndIfuSchema(tx);
  await ensureQaOpsSchema(tx);
  await ensureRdProjectOpsSchema(tx);

  const departments = (
    await tx.query("SELECT id, code, name, unit_type FROM core.org_unit WHERE status = 'ACTIVE' ORDER BY code")
  ).rows;
  const warehouses = (
    await tx.query(
      `SELECT w.id, w.code, w.name, w.purpose, o.code AS dept_code, o.name AS dept_name
         FROM master.warehouse w
         LEFT JOIN core.org_unit o ON o.id = w.owner_org_unit_id
        WHERE w.status = 'ACTIVE'
        ORDER BY w.code`
    )
  ).rows;

  const countsRow = (
    await tx.query(`
      SELECT
        (SELECT count(*)::int FROM master.item WHERE status = 'ACTIVE') AS items_count,
        (SELECT count(*)::int FROM inv.lot) AS lots_count,
        (SELECT count(*)::int FROM asset.asset) AS assets_count,
        (SELECT count(*)::int FROM kit.bom) AS kit_boms_count,
        (SELECT count(*)::int FROM prep.formula) AS prep_formulas_count,
        (SELECT count(*)::int FROM device.device_model) AS device_models_count,
        (SELECT count(*)::int FROM kit.routing) AS routings_count,
        (SELECT count(*)::int FROM qms.qc_spec) AS qc_specs_count,
        (SELECT count(*)::int FROM qms.qc_method) AS qc_methods_count,
        (SELECT count(*)::int FROM rd.project) AS rd_projects_count,
        (SELECT count(*)::int FROM rd.project_task) AS rd_tasks_count,
        (SELECT count(*)::int FROM oligo.ps_method) AS oligo_methods_count,
        (SELECT count(*)::int FROM oligo.ps_workflow) AS oligo_workflows_count
    `)
  ).rows[0];

  const recentLogs = (
    await tx.query(
      `SELECT id, template_key, template_name, target_dept_code, target_warehouse_code,
              file_name, total_rows, created_count, updated_count, error_count,
              errors_json, actor_name, created_at
         FROM core.excel_import_log
        ORDER BY created_at DESC
        LIMIT 25`
    )
  ).rows;

  return {
    departments,
    warehouses,
    stats: countsRow,
    recent_logs: recentLogs,
  };
}

export async function executeExcelBatchImport(tx: Tx, actor: AuthzActor, input: Record<string, unknown>) {
  await ensureExcelImportSchema(tx);
  await ensureKitBomRoutingAndIfuSchema(tx);
  await ensureQaOpsSchema(tx);
  await ensureRdProjectOpsSchema(tx);

  const actorDisplayName = normStr(actor.name) || "Quản trị viên";
  const uomCache = new Map<string, string>();
  const orgCache = new Map<string, string>();
  const whLocCache = new Map<string, { warehouse_id: string; location_id: string }>();

  const templateKey = normStr(input.template_key, "INVENTORY_STOCK").toUpperCase();
  const templateName = normStr(input.template_name, templateKey);
  const targetDeptCode = normStr(input.target_dept_code) || null;
  const targetWarehouseCode = normStr(input.target_warehouse_code) || null;
  const fileName = normStr(input.file_name, "import.xlsx");
  const rawRows = Array.isArray(input.rows) ? (input.rows as Record<string, unknown>[]) : [];

  let createdCount = 0;
  let updatedCount = 0;
  const errors: { row_no: number; code?: string; message: string }[] = [];

  if (templateKey === "INVENTORY_STOCK") {
    await authorizeAnywhereOneOf(tx, actor, [
      "master.item.manage",
      "inv.receipt.manage",
      "inv.document.post",
      "device.model.manage",
      "kit.bom.manage",
      "oligo.sop.manage",
      "prep.formula.manage",
      "rd.project.manage",
      "qms.spec.manage",
    ]);
    const hasStockRows = rawRows.some((r) => extractStockQty(r) > 0);
    if (hasStockRows) {
      await authorizeAnywhereOneOf(tx, actor, [
        "inv.receipt.manage",
        "inv.document.post",
        "master.item.manage",
        "device.model.manage",
        "kit.bom.manage",
        "oligo.sop.manage",
        "prep.formula.manage",
        "rd.project.manage",
        "qms.spec.manage",
      ]);
    }
    const canReleaseOpeningLot = Boolean(input.is_audited_opening_balance);

    const pendingStockTargets = new Map<
      string,
      {
        rowNo: number;
        itemCode: string;
        itemId: string;
        baseUom: string;
        lotId: string;
        lotStatus: string;
        warehouseId: string;
        locationId: string;
        targetQty: number;
      }
    >();

    for (let i = 0; i < rawRows.length; i++) {
      const r = rawRows[i];
      const sp = `sp_inv_${i}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const itemName = normStr(
          r.item_name ||
            r.material_name ||
            r["Tên vật tư"] ||
            r["Tên vật tư *"] ||
            r["Tên vật tư / Sản phẩm"] ||
            r["Tên NVL"] ||
            r["Tên Nguyên Liệu"] ||
            r["Tên nguyên liệu"]
        );
        const itemCode =
          normCode(
            r.item_code ||
              r.material_code ||
              r["Mã vật tư"] ||
              r["Mã vật tư *"] ||
              r["Mã vật tư (SKU)"] ||
              r["Mã NVL"] ||
              r["Mã Nguyên Liệu"] ||
              r["Mã nguyên liệu"]
          ) || normCode(itemName);
        if (!itemCode || !itemName) {
          throw new Error("Thiếu Mã vật tư (item_code) hoặc Tên vật tư (item_name)");
        }
        const rawLocation = normStr(r.location || r["Vị Trí"] || r["Vị trí"]);
        const rawNotes = normStr(r.notes || r["Ghi chú"]);
        const combinedNotes = [rawNotes, rawLocation ? `Vị trí: ${rawLocation}` : ""].filter(Boolean).join(" · ") || null;
        const itemRes = await ensureItemByCode(
          tx,
          actor,
          {
            code: itemCode,
            name: itemName,
            item_type: normStr(
              r.item_type ||
                r.category ||
                r["Phân loại"] ||
                r["Phân loại *"] ||
                r["Phân nhóm"] ||
                r["Loại hàng"] ||
                r["Nhóm vật tư"] ||
                r["Danh Mục"] ||
                r["Danh mục"],
              "RAW_MATERIAL"
            ),
            base_uom: normStr(
              r.base_uom || r.unit || r["Đơn vị"] || r["Đơn vị *"] || r["Đơn Vị"] || r["Đơn vị tính"]
            ),
            storage_condition: normStr(r.storage_condition || r["Bảo quản"] || rawLocation, "RT"),
            shelf_life_days: normNum(r.shelf_life_days || r["Hạn dùng (ngày)"], 365),
            min_stock: normNum(r.min_stock || r["Tồn tối thiểu"] || r["Định mức (Min)"], 0),
            notes: combinedNotes,
          },
          uomCache
        );
        if (itemRes.created) createdCount++;
        else updatedCount++;

        const qty = extractStockQty(r);
        const rawLotCode = normStr(r.lot_code || r.lot_number || r["Số lô"] || r["Số Lô"] || r["Mã lô"]);
        const hasExplicitLot = Boolean(rawLotCode && rawLotCode !== "-");
        const lotCode = normCode(hasExplicitLot ? rawLotCode : `${itemCode}-L01`, `${itemCode}-L01`);
        if ((qty > 0 || hasExplicitLot) && itemRes.tracking !== "NONE") {
          const lotStatus = canReleaseOpeningLot ? "RELEASED" : "QUARANTINE";
          const mfgDate = normDate(r.mfg_date || r["Ngày SX"] || r["Ngày sản xuất"] || r["Ngày nhập"]);
          let expiryDate =
            normDate(
              r.expiry_date ||
                r.expire_date ||
                r["Hạn dùng"] ||
                r["Hạn Dùng"] ||
                r["Hạn sử dụng"] ||
                r["HSD"]
            ) || "2027-12-31";
          if (mfgDate && expiryDate && expiryDate < mfgDate) {
            expiryDate = mfgDate;
          }
          const rawMfrLot = normStr(
            r.mfr_lot_no || r.manufacturer_lot || r["Lô NSX"] || r["Lot NSX"] || r["Số lô NSX (Mfg Lot)"] || r["Lô nhà sản xuất"]
          );
          const mfrLot = rawMfrLot && rawMfrLot !== "-" ? rawMfrLot : lotCode;

          let lot = (
            await tx.query("SELECT id, status, origin FROM inv.lot WHERE item_id = $1 AND upper(code) = upper($2) LIMIT 1", [
              itemRes.id,
              lotCode,
            ])
          ).rows[0];

          if (!lot) {
            lot = (
              await tx.query(
                `INSERT INTO inv.lot (code, item_id, mfr_lot_no, mfg_date, expiry_date, status, origin, created_by, updated_by)
                 VALUES ($1, $2, $3, $4, $5, $6, 'OPENING', $7, $7)
                 ON CONFLICT (item_id, code) DO UPDATE
                   SET expiry_date = COALESCE(EXCLUDED.expiry_date, inv.lot.expiry_date),
                       mfr_lot_no = COALESCE(EXCLUDED.mfr_lot_no, inv.lot.mfr_lot_no)
                 RETURNING id, status, origin`,
                [lotCode, itemRes.id, mfrLot, mfgDate, expiryDate, lotStatus, actor.userId]
              )
            ).rows[0];
          } else if (lot.origin === "OPENING" && lot.status === "QUARANTINE" && canReleaseOpeningLot) {
            lot = (
              await tx.query(
                "UPDATE inv.lot SET status = 'RELEASED', version = version + 1, updated_at = now(), updated_by = $2 WHERE id = $1 RETURNING id, status, origin",
                [lot.id, actor.userId]
              )
            ).rows[0];
          }

          const whLoc = await resolveWarehouseAndLocation(
            tx,
            actor,
            normStr(r.warehouse_code || r["Mã kho"]) || targetWarehouseCode,
            normStr(r.dept_code || r["Mã phòng"]) || targetDeptCode,
            ["QUARANTINE", "PENDING_QC", "REJECTED"].includes(String(lot.status)),
            whLocCache,
            orgCache
          );

          if (qty > 0) {
            const batchKey = `${itemRes.id}:${lot.id}:${whLoc.location_id}`;
            const cur = pendingStockTargets.get(batchKey);
            if (cur) {
              cur.targetQty = Math.round((cur.targetQty + qty) * 1e6) / 1e6;
            } else {
              pendingStockTargets.set(batchKey, {
                rowNo: i + 1,
                itemCode,
                itemId: itemRes.id,
                baseUom: itemRes.base_uom,
                lotId: lot.id,
                lotStatus: String(lot.status),
                warehouseId: whLoc.warehouse_id,
                locationId: whLoc.location_id,
                targetQty: qty,
              });
            }
          }
        }
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (e: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        errors.push({
          row_no: i + 1,
          code: normStr(r.item_code || r.material_code || r["Mã vật tư"]),
          message: e?.message || String(e),
        });
      }
    }

    let balIdx = 0;
    for (const target of pendingStockTargets.values()) {
      balIdx++;
      const sp = `sp_inv_bal_${balIdx}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        if (canReleaseOpeningLot && target.lotStatus === "RELEASED") {
          const qRows = (
            await tx.query(
              `SELECT sb.location_id AS from_loc_id, (sb.qty_on_hand - sb.qty_reserved)::float AS avail_qty
                 FROM inv.stock_balance sb
                 JOIN master.location loc ON loc.id = sb.location_id
                WHERE sb.item_id = $1
                  AND sb.lot_id = $2
                  AND sb.container_id IS NULL
                  AND loc.warehouse_id = $3
                  AND loc.is_quarantine = true
                  AND sb.location_id <> $4
                  AND (sb.qty_on_hand - sb.qty_reserved) > 0`,
              [target.itemId, target.lotId, target.warehouseId, target.locationId]
            )
          ).rows as { from_loc_id: string; avail_qty: number }[];
          for (const qr of qRows) {
            const putawayDoc = await createStockDocument(
              tx,
              actor,
              {
                doc_type: "TRANSFER",
                reason_code: "PUTAWAY",
                warehouse_id: target.warehouseId,
                notes: `Tự động chuyển kệ chính khi mở khóa tồn đầu kỳ (${fileName})`,
                lines: [
                  {
                    item_id: target.itemId,
                    lot_id: target.lotId,
                    from_location_id: qr.from_loc_id,
                    to_location_id: target.locationId,
                    qty: qr.avail_qty,
                    uom: target.baseUom,
                  },
                ],
              },
              { trusted: true }
            );
            await runTransition(
              tx,
              stockDocumentMachine,
              actor,
              { id: putawayDoc.id, action: "post", expectedVersion: putawayDoc.version },
              { trusted: true }
            );
          }
        }
        const prevBalRow = (
          await tx.query(
            `SELECT id, qty_on_hand::float AS qty_on_hand
               FROM inv.stock_balance
              WHERE item_id = $1 AND lot_id = $2 AND container_id IS NULL AND location_id = $3
              LIMIT 1`,
            [target.itemId, target.lotId, target.locationId]
          )
        ).rows[0];
        const prevQty = Number(prevBalRow?.qty_on_hand ?? 0);
        const deltaQty = Math.round((target.targetQty - prevQty) * 1e6) / 1e6;

        if (Math.abs(deltaQty) > 1e-9) {
          const doc = await createStockDocument(
            tx,
            actor,
            {
              doc_type: deltaQty > 0 ? "RECEIPT" : "ADJUSTMENT",
              reason_code: "INITIAL_BALANCE",
              warehouse_id: target.warehouseId,
              notes: `Nhập tồn kho đầu kỳ từ file Excel (${fileName})`,
              lines: [
                {
                  item_id: target.itemId,
                  lot_id: target.lotId,
                  ...(deltaQty > 0
                    ? { to_location_id: target.locationId }
                    : { from_location_id: target.locationId }),
                  qty: Math.abs(deltaQty),
                  uom: target.baseUom,
                },
              ],
            },
            { trusted: true }
          );
          await runTransition(
            tx,
            stockDocumentMachine,
            actor,
            { id: doc.id, action: "post", expectedVersion: doc.version },
            { trusted: true }
          );
        }
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (e: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        errors.push({ row_no: target.rowNo, code: target.itemCode, message: e?.message || String(e) });
      }
    }
  } else if (templateKey === "LAB_EQUIPMENT") {
    await authorizeAnywhere(tx, actor, "asset.manage");
    const seenInBatch = new Map<string, number>();
    for (let i = 0; i < rawRows.length; i++) {
      const r = rawRows[i];
      const sp = `sp_eq_${i}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        let code = normStr(r.asset_code || r.code || r["Mã thiết bị"])
          .replace(/\s+/g, "")
          .toUpperCase()
          .slice(0, 40);
        if (!code) {
          code = normCode(r.asset_code || r.code || r["Mã thiết bị"]);
        }
        if (seenInBatch.has(code)) {
          const cnt = (seenInBatch.get(code) ?? 1) + 1;
          seenInBatch.set(code, cnt);
          code = code === "SX4-MIN.01" ? `SX4-MIN.0${cnt}` : `${code}-${cnt}`;
        } else {
          seenInBatch.set(code, 1);
        }

        const name = normStr(r.asset_name || r.name || r["Tên thiết bị"]);
        if (!code || !name) throw new Error("Thiếu Mã thiết bị (asset_code) hoặc Tên thiết bị (asset_name)");

        const rawTypeOrCat = normStr(r.asset_type || r["Loại thiết bị"], "OTHER");
        const rawTypeUpper = rawTypeOrCat.toUpperCase();
        const validTypes = [
          "SYNTHESIZER",
          "HPLC",
          "PCR",
          "CENTRIFUGE",
          "FREEZER",
          "BALANCE",
          "SPECTROPHOTOMETER",
          "MASS_SPEC",
          "OTHER",
        ];
        let assetType = validTypes.includes(rawTypeUpper) ? rawTypeUpper : "";
        if (!assetType) {
          const u = `${name} ${code} ${rawTypeOrCat}`.toUpperCase();
          if (u.includes("PCR") || u.includes("LUÂN NHIỆT") || u.includes("TCM")) assetType = "PCR";
          else if (u.includes("TỦ ÂM") || u.includes("TỦ ĐÔNG") || u.includes("TỦ LẠNH") || u.includes("TÂ") || u.includes("TĐ")) assetType = "FREEZER";
          else if (u.includes("CÂN") || u.includes("ĐO PH") || u.includes("MPH") || u.includes("CA.")) assetType = "BALANCE";
          else if (u.includes("LY TÂM") || u.includes("SPINDOWN") || u.includes("CEN") || u.includes("SD.")) assetType = "CENTRIFUGE";
          else if (u.includes("ĐỌC GEL") || u.includes("QUANG PHỔ") || u.includes("MGR") || u.includes("MGG")) assetType = "SPECTROPHOTOMETER";
          else assetType = "OTHER";
        }

        const equipmentCategory =
          normStr(r.equipment_category || r["Phân nhóm gốc"]) ||
          (!validTypes.includes(rawTypeUpper) && rawTypeOrCat ? rawTypeOrCat : "Thiết bị");
        const location = normStr(r.location || r["Vị trí phòng"] || r["Vị trí"]) || null;

        // Auto-detect department from code/location if not explicitly provided
        let rowDeptCode = normStr(r.dept_code || r["Mã phòng"]);
        if (!rowDeptCode) {
          if (code.startsWith("QC") || (location && location.toUpperCase().includes("QC"))) rowDeptCode = "P-QA";
          else if (
            code.startsWith("OLI") ||
            code.startsWith("OLG") ||
            code.startsWith("HPLC") ||
            assetType === "SYNTHESIZER" ||
            (location && location.toUpperCase().includes("OLIGO"))
          )
            rowDeptCode = "P-OLIGO";
          else if (code.startsWith("SX")) rowDeptCode = "P-KIT";
          else rowDeptCode = targetDeptCode || "P-KIT";
        }
        const orgUnitId = await resolveOrgUnitId(tx, rowDeptCode, orgCache);

        const rawDesc = normStr(r["Mô tả"]);
        let manufacturer = normStr(r.manufacturer || r["Hãng sản xuất"]) || null;
        let model = normStr(r.model || r["Model"]) || null;
        let serialNo = normStr(r.serial_no || r["Số Serial"]) || null;
        if (!model && !serialNo && rawDesc) {
          const parts = rawDesc.split("/").map((p) => p.trim()).filter(Boolean);
          if (parts.length >= 2) {
            model = parts[0];
            serialNo = parts.slice(1).join("/");
          } else {
            serialNo = parts[0] || null;
          }
        }

        const calDays = normNum(
          r.calibration_interval_days || r["Chu kỳ hiệu chuẩn (ngày)"] || r["Chu kỳ bảo trì (ngày)"],
          180
        );
        const lastCal = normDate(
          r.last_calibration_date || r["Ngày bảo trì gần nhất"] || r["Ngày bảo trì gần nhất (YYYY-MM-DD)"]
        );
        let nextCal = normDate(r.next_calibration_due || r["Hạn hiệu chuẩn"]);
        if (!nextCal && lastCal) {
          const step = calDays > 0 ? calDays : 180;
          const dt = new Date(`${lastCal}T00:00:00Z`);
          dt.setUTCDate(dt.getUTCDate() + step);
          while (dt.toISOString().slice(0, 10) < "2026-12-01") {
            dt.setUTCDate(dt.getUTCDate() + step);
          }
          nextCal = dt.toISOString().slice(0, 10);
        }
        if (!nextCal) nextCal = "2027-06-30";

        const rawStatus = normStr(r.status || r["Trạng thái"], "IN_SERVICE").toUpperCase();
        const status =
          rawStatus === "ACTIVE" || rawStatus === "IN_SERVICE"
            ? "IN_SERVICE"
            : ["UNDER_MAINTENANCE", "OUT_OF_CALIBRATION", "RETIRED"].includes(rawStatus)
              ? rawStatus
              : "IN_SERVICE";
        const notes = normStr(r.notes || r["Ghi chú"] || rawDesc) || null;

        const existing = (await tx.query("SELECT id FROM asset.asset WHERE upper(code) = upper($1) LIMIT 1", [code])).rows[0];
        if (existing) {
          await tx.query(
            `UPDATE asset.asset
                SET name = $2, asset_type = $3, owner_org_unit_id = $4, manufacturer = $5,
                    model = $6, serial_no = $7, calibration_interval_days = $8,
                    next_calibration_due = $9, status = $10, location = $11,
                    equipment_category = $12, last_calibration_date = $13, notes = $14,
                    updated_at = now(), updated_by = $15
              WHERE id = $1`,
            [
              existing.id,
              name,
              assetType,
              orgUnitId,
              manufacturer,
              model,
              serialNo,
              calDays,
              nextCal,
              status,
              location,
              equipmentCategory,
              lastCal,
              notes,
              actor.userId,
            ]
          );
          updatedCount++;
        } else {
          const ins = (
            await tx.query(
              `INSERT INTO asset.asset (
                 code, name, asset_type, owner_org_unit_id, manufacturer, model,
                 serial_no, calibration_interval_days, next_calibration_due, status,
                 location, equipment_category, last_calibration_date, notes,
                 created_by, updated_by
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15)
               RETURNING id`,
              [
                code,
                name,
                assetType,
                orgUnitId,
                manufacturer,
                model,
                serialNo,
                calDays,
                nextCal,
                status,
                location,
                equipmentCategory,
                lastCal,
                notes,
                actor.userId,
              ]
            )
          ).rows[0];
          if (assetType === "SYNTHESIZER") {
            const cols = normNum(r.column_positions, 48);
            await tx.query(
              `INSERT INTO oligo.synthesizer (asset_id, column_positions, supported_scales)
               VALUES ($1, $2, ARRAY['25nmol','50nmol','200nmol','1umol'])
               ON CONFLICT (asset_id) DO NOTHING`,
              [ins.id, cols]
            );
          }
          createdCount++;
        }
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (e: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        errors.push({ row_no: i + 1, code: normStr(r.asset_code || r["Mã thiết bị"]), message: e?.message || String(e) });
      }
    }
  } else if (templateKey === "KIT_BOM_FORMULA") {
    await authorizeAnywhereOneOf(tx, actor, ["kit.bom.manage", "rd.project.manage", "rd.transfer.manage"]);
    // Chỉ ánh xạ các mã SX thuộc Phòng Sản xuất Kit (không ánh xạ nhân sự đã chuyển sang Kho / Kinh Doanh / R&D)
    const STAFF_CODE_MAP: Record<string, string> = {
      SX01: "Nguyễn Thị Thùy Trâm (NV-ABT-037)",
      SX02: "Võ Thanh Ngân (NV-ABT-038)",
      SX04: "Nguyễn Cao Mỹ Anh (NV-ABT-039)",
      SX05: "Võ Thị Lệ Quyên (NV-ABT-040)",
      SX06: "Nguyễn Lê Thảo Phương (NV-ABT-041)",
      SX07: "Đoàn Hồng Sơn (NV-ABT-036)",
      SX10: "Nguyễn Thị Tuyết Nhi (NV-ABT-042)",
      SX11: "Trương Thị Ngọc Thùy (NV-ABT-043)",
      SX12: "Đặng Thị Thanh Mai (NV-ABT-044)",
    };
    const { kit_staff: activeKitStaff } = await listDepartmentStaffForKitAndQa(tx);

    const grouped = new Map<string, Record<string, unknown>[]>();
    let currentBomCode = "";
    for (const r of rawRows) {
      const explicitCode = normCode(
        r.bom_code || r["Mã BOM"] || r.product_code || r["Mã sản phẩm"] || r["Mã sản phẩm (*)"]
      );
      if (explicitCode) {
        currentBomCode = explicitCode.toUpperCase().startsWith("BOM-") ? explicitCode : `BOM-${explicitCode}`;
      }
      if (!currentBomCode) continue;
      const arr = grouped.get(currentBomCode) ?? [];
      arr.push(r);
      grouped.set(currentBomCode, arr);
    }

    let groupIdx = 0;
    for (const [bomCode, lines] of grouped.entries()) {
      groupIdx++;
      const sp = `sp_kbom_${groupIdx}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const first = lines[0];
        const rawType = normStr(
          first.bom_type || first["Loại BOM"] || (fileName.toLowerCase().includes("ban_thanh_pham") || fileName.toLowerCase().includes("semi") ? "SEMI_FINISHED" : "FINISHED_KIT"),
          "FINISHED_KIT"
        ).toUpperCase();
        const isSemiFinished = rawType.includes("SEMI") || rawType.includes("BTP") || rawType.includes("BAN_THANH_PHAM");
        const dbBomType = isSemiFinished ? "semi_finished" : "finished_good";

        const productCode = normCode(
          first.product_code || first["Mã sản phẩm"] || first["Mã sản phẩm (*)"],
          bomCode.replace(/^BOM-/i, "")
        );
        const productName = normStr(
          first.product_name || first["Tên sản phẩm"] || first["Tên sản phẩm (*)"],
          `Sản phẩm ${productCode}`
        );
        const parentItemCode =
          normStr(first.parent_item_code || first["Mã sản phẩm chính"]) || productCode;

        const rawCat = normStr(
          first.bom_category || first.product_category || first["Phân loại Kit"] || first["Nhóm sản phẩm"] || first["Danh mục (PCR Kit/..)"]
        );
        const bomCategory =
          rawCat === "PCR Kit" || rawCat === "Tách chiết / Khác"
            ? rawCat
            : /pcr|mix/i.test(`${rawCat} ${productName}`) && !/tách chiết|extraction/i.test(`${rawCat} ${productName}`)
              ? "PCR Kit"
              : "Tách chiết / Khác";

        const specStr = normStr(first.specification || first["Quy cách"]);
        const specMatch = specStr.match(/(\d+(?:\.\d+)?)/);
        const parsedSpecNum = specMatch ? Number(specMatch[1]) : 0;

        const baseUomRaw = normStr(
          first.base_uom || first["Đơn vị tính SP"] || first["Đơn vị tính SP (*)"],
          isSemiFinished ? "mL" : "bộ"
        );
        const baseQty = isSemiFinished
          ? Math.max(1, normNum(first.base_qty, parsedSpecNum > 0 ? parsedSpecNum : 1))
          : Math.max(1, normNum(first.base_qty, 1));
        const testsPerKit = Math.max(
          1,
          Math.round(normNum(first.tests_per_kit || first["Số test/bộ"], parsedSpecNum > 0 ? parsedSpecNum : 50))
        );

        const shelfLifeMonths = Math.max(
          1,
          Math.round(normNum(first.shelf_life_months || first["Hạn sử dụng (tháng)"], 12))
        );
        const shelfLifeDays = Math.max(
          1,
          Math.round(normNum(first.shelf_life_days || first["Hạn dùng (ngày)"], shelfLifeMonths * 30))
        );
        const storageStr = normStr(
          first.storage_condition || first["Điều kiện bảo quản"],
          bomCategory === "PCR Kit" ? "-20°C" : "15-25°C"
        );
        const qcRetQty = Math.max(0, normNum(first.qc_retention_qty || first["Lượng QC/lưu kho"], isSemiFinished ? 0 : 1));
        const phRaw = normStr(first.ph_range || first["Phạm vi pH (Min-Max)"]);
        const phParts = phRaw.match(/(\d+(?:\.\d+)?)\s*[-–~]\s*(\d+(?:\.\d+)?)/);
        const phMin = phParts ? Number(phParts[1]) : null;
        const phMax = phParts ? Number(phParts[2]) : null;

        const rawStaff = normStr(
          first.responsible_person || first["Người phụ trách"] || first["Người phụ trách (Mã NV)"] || first["Người phụ trách \n(Mã NV)"] || first["Người phụ trách \r\n(Mã NV)"]
        );
        const mappedStaff = STAFF_CODE_MAP[rawStaff.toUpperCase()] || rawStaff;
        let responsible: string | null = null;
        if (mappedStaff) {
          if (activeKitStaff.length > 0) {
            const matchedKit = matchDepartmentStaffName(mappedStaff, activeKitStaff);
            responsible = matchedKit ? matchedKit.display_name : null;
          } else {
            responsible = STAFF_CODE_MAP[rawStaff.toUpperCase()] || null;
          }
        }
        const tccsCode = normStr(first.tccs_code || first["Mã TCCS"], `TCCS ${parentItemCode}:2026/ABT`);
        const bomName = normStr(
          first.bom_name || first["Tên công thức BOM"],
          `Định mức ${productName}${specStr ? ` (${specStr})` : ""}`
        );
        const orgUnitId = await resolveOrgUnitId(tx, normStr(first.dept_code) || targetDeptCode || "P-KIT", orgCache);

        const prodItem = await ensureItemByCode(
          tx,
          actor,
          {
            code: productCode,
            name: productName,
            item_type: isSemiFinished ? "SEMI_FINISHED" : "FINISHED_KIT",
            base_uom: baseUomRaw,
            storage_condition: storageStr,
            shelf_life_days: shelfLifeDays,
          },
          uomCache
        );

        let bom = (
          await tx.query(
            `SELECT id FROM kit.bom
              WHERE upper(code) = upper($1)
                 OR (product_item_id = $2 AND upper(coalesce(nullif(trim(variant_code), ''), 'BASE')) = 'BASE' AND status = 'EFFECTIVE')
              ORDER BY (upper(code) = upper($1)) DESC
              LIMIT 1`,
            [bomCode, prodItem.id]
          )
        ).rows[0];
        if (bom) {
          await tx.query(
            `UPDATE kit.bom
                SET name = $2, product_item_id = $3, base_qty = $4, base_uom = $5,
                    tests_per_kit = $6, shelf_life_days = $7, shelf_life_months = $8,
                    bom_type = $9, bom_category = $10, parent_item_code = $11,
                    tccs_code = $12, responsible_person_name = $13, specification = $14,
                    storage_condition = $15, qc_retention_qty = $16, ph_min = $17, ph_max = $18,
                    status = 'EFFECTIVE', updated_at = now(), updated_by = $19
              WHERE id = $1`,
            [
              bom.id,
              bomName,
              prodItem.id,
              baseQty,
              prodItem.base_uom,
              testsPerKit,
              shelfLifeDays,
              shelfLifeMonths,
              dbBomType,
              bomCategory,
              parentItemCode,
              tccsCode,
              responsible,
              specStr || `${testsPerKit} tests`,
              storageStr,
              qcRetQty,
              phMin,
              phMax,
              actor.userId,
            ]
          );
          await tx.query("DELETE FROM kit.bom_line WHERE bom_id = $1", [bom.id]);
          updatedCount++;
        } else {
          const nextVer = Number(
            (await tx.query("SELECT coalesce(max(bom_version), 0) + 1 AS v FROM kit.bom WHERE product_item_id = $1", [prodItem.id])).rows[0]?.v ?? 1
          );
          bom = (
            await tx.query(
              `INSERT INTO kit.bom (
                 code, org_unit_id, product_item_id, bom_version, name, base_qty, base_uom,
                 tests_per_kit, shelf_life_days, shelf_life_months, bom_type, bom_category,
                 parent_item_code, tccs_code, responsible_person_name, specification,
                 storage_condition, qc_retention_qty, ph_min, ph_max, variant_code, supply_form,
                 status, created_by, updated_by
               ) VALUES (
                 $1, $2, $3, $21, $4, $5, $6,
                 $7, $8, $9, $10, $11,
                 $12, $13, $14, $15,
                 $16, $17, $18, $19, 'BASE', 'NO_SPLIT_NO_IC',
                 'EFFECTIVE', $20, $20
               )
               RETURNING id`,
              [
                bomCode,
                orgUnitId,
                prodItem.id,
                bomName,
                baseQty,
                prodItem.base_uom,
                testsPerKit,
                shelfLifeDays,
                shelfLifeMonths,
                dbBomType,
                bomCategory,
                parentItemCode,
                tccsCode,
                responsible,
                specStr || `${testsPerKit} tests`,
                storageStr,
                qcRetQty,
                phMin,
                phMax,
                actor.userId,
                nextVer,
              ]
            )
          ).rows[0];
          createdCount++;
        }

        const VALID_ROLES = new Set([
          "MASTER_MIX",
          "PRIMER_PROBE",
          "ENZYME",
          "INTERNAL_CONTROL",
          "POSITIVE_CONTROL",
          "NEGATIVE_CONTROL",
          "EXTRACTION_BUFFER",
          "PCR_TUBE_STRIP",
          "PACKAGING",
          "SEMI_FINISHED",
          "REAGENT",
        ]);

        let lineNo = 0;
        for (let idx = 0; idx < lines.length; idx++) {
          const l = lines[idx];
          const compCode = normCode(l.component_code || l["Mã NVL thành phần"] || l["Mã nguyên liệu (*)"]);
          if (!compCode || compCode.toUpperCase() === productCode.toUpperCase()) continue;
          const compName = normStr(l.component_name || l["Tên NVL thành phần"], compCode);
          const compUom = normStr(l.uom || l["Đơn vị"] || l["Đơn vị ND (*)"], "mL");
          const compUomVerified = await ensureUomExists(tx, compUom, uomCache, "mL");

          const codeU = compCode.toUpperCase();
          const rawRole = normStr(l.component_role || l["Vai trò thành phần"]).toUpperCase();
          const inferredRole = VALID_ROLES.has(rawRole)
            ? rawRole
            : codeU.startsWith("VT-TUBE-")
              ? "PCR_TUBE_STRIP"
              : /^A00[123]$/i.test(codeU)
                ? "INTERNAL_CONTROL"
                : codeU === "NC"
                  ? "NEGATIVE_CONTROL"
                  : /^(PS|PM|SD)/i.test(codeU)
                    ? "POSITIVE_CONTROL"
                    : /^M[A-Z0-9]/i.test(codeU) && compUom.toLowerCase().includes("test")
                      ? "MASTER_MIX"
                      : /^(CTT|DGM|HGM|HGPK|DGU|HGU|CNM|CNN|CNV|FAL|TIP)/i.test(codeU)
                        ? "PACKAGING"
                        : /^(F|R|P)\d/i.test(codeU)
                          ? "PRIMER_PROBE"
                          : /^ST\d/i.test(codeU)
                            ? "EXTRACTION_BUFFER"
                            : "REAGENT";

          const compItem = await ensureItemByCode(
            tx,
            actor,
            {
              code: compCode,
              name: compName,
              item_type:
                inferredRole === "MASTER_MIX" || inferredRole === "EXTRACTION_BUFFER"
                  ? "SEMI_FINISHED"
                  : inferredRole === "PACKAGING" || inferredRole === "PCR_TUBE_STRIP"
                    ? "CONSUMABLE"
                    : "REAGENT",
              base_uom: compUomVerified,
              storage_condition: storageStr,
            },
            uomCache
          );
          const qtyPerBase = Math.max(0.000001, normNum(l.qty_per_base || l["Định mức/bộ"] || l["Số lượng ND (*)"], 1));
          const scrapPct = normNum(l.scrap_pct || l["Hao hụt (%)"], 0);
          const lineNotes = normStr(l.notes || l["Ghi chú"]) || null;
          const isPackaging = inferredRole === "PACKAGING" || inferredRole === "PCR_TUBE_STRIP";

          lineNo++;
          await tx.query(
            `INSERT INTO kit.bom_line (
               bom_id, line_no, component_item_id, qty_per_base, uom, scrap_pct,
               box_no, component_role, is_critical, is_mix_component,
               is_demo_fixed_component, include_in_qc_retention, notes, created_by, updated_by
             ) VALUES ($1, $2, $3, $4, $5, $6, 1, $7, true, $8, $9, $10, $11, $12, $12)`,
            [
              bom.id,
              lineNo,
              compItem.id,
              qtyPerBase,
              compUomVerified,
              scrapPct,
              inferredRole,
              !isPackaging,
              isPackaging,
              !isPackaging,
              lineNotes,
              actor.userId,
            ]
          );
        }
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (e: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        errors.push({ row_no: groupIdx, code: bomCode, message: e?.message || String(e) });
      }
    }
  } else if (templateKey === "PREP_OLIGO_FORMULA") {
    await authorizeAnywhereOneOf(tx, actor, ["prep.formula.manage", "oligo.sop.manage", "kit.bom.manage", "rd.project.manage"]);
    const formulaDeptScope = normalizePrepDeptScope(targetDeptCode) ?? "OLIGO";
    let lastFCode = "";
    let lastFName = "";
    let lastCategory = "";
    const grouped = new Map<string, Record<string, unknown>[]>();
    for (const r of rawRows) {
      const explicitCode = normCode(r.formula_code || r.code || r["Mã công thức"]);
      const rowName = normStr(r.formula_name || r.name || r["Tên công thức pha chế"] || r["Tên công thức"]);
      const rowCat = normStr(r.category || r["Nhóm pha chế"] || r["Nhóm"]);
      const hasIngredient = Boolean(normCode(r.ingredient_code || r.material_code || r["Mã nguyên liệu"]));
      let fCode = explicitCode;
      if (fCode) {
        lastFCode = fCode;
        if (rowName) lastFName = rowName;
        if (rowCat) lastCategory = rowCat;
      } else if (rowName) {
        fCode = normCode(rowName);
        lastFCode = fCode;
        lastFName = rowName;
        if (rowCat) lastCategory = rowCat;
      } else if (hasIngredient && lastFCode) {
        fCode = lastFCode;
      }
      if (!fCode) continue;
      const hydrated =
        !explicitCode && !rowName && lastFName
          ? { ...r, formula_name: lastFName, ...(lastCategory && !rowCat ? { category: lastCategory } : {}) }
          : r;
      const arr = grouped.get(fCode) ?? [];
      arr.push(hydrated);
      grouped.set(fCode, arr);
    }
    let groupIdx = 0;
    for (const [formulaCode, lines] of grouped.entries()) {
      groupIdx++;
      const sp = `sp_prep_${groupIdx}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const first = lines[0];
        const formulaName = normStr(
          first.formula_name || first.name || first["Tên công thức pha chế"] || first["Tên công thức"],
          `Công thức ${formulaCode}`
        );
        const category = normStr(first.category || first["Nhóm pha chế"] || first["Nhóm"], "Đệm & Hóa chất Tổng hợp");
        const ingCodes = new Set(
          lines
            .map((l) => normCode(l.ingredient_code || l.material_code || l["Mã nguyên liệu"]).toUpperCase())
            .filter(Boolean)
        );
        let outputCode = normCode(first.output_item_code || first["Mã hóa chất đích"], formulaCode);
        if (ingCodes.has(outputCode.toUpperCase())) {
          outputCode = normCode(`PREP-${formulaCode}`, `${formulaCode}-TP`);
        }
        const outputName = normStr(first.output_item_name || first["Tên hóa chất đích"], formulaName);
        const basisQty = Math.max(0.001, normNum(first.basis_qty ?? first["Mẻ chuẩn"], 1000));
        const basisUom = normStr(first.basis_uom || first["Đơn vị mẻ"] || first.unit, "mL");
        const shelfLifeDays = Math.max(1, Math.round(normNum(first.shelf_life_days ?? first["Hạn dùng (ngày)"], 180)));
        const instructions = normStr(first.instructions || first.description || first["Hướng dẫn pha chế SOP"] || first["Mô tả"]) || null;
        const requiresQc = parseBoolFlag(first.requires_qc ?? first["Yêu cầu QC"] ?? first["QC"], false);
        const incubationDays = Math.max(0, Math.round(normNum(first.incubation_days ?? first["Ủ (ngày)"], 0)));

        const outItem = await ensureItemByCode(
          tx,
          actor,
          {
            code: outputCode,
            name: outputName,
            item_type: "SEMI_FINISHED",
            base_uom: basisUom,
            shelf_life_days: shelfLifeDays,
          },
          uomCache
        );

        let formula = (
          await tx.query(
            "SELECT id FROM prep.formula WHERE dept_scope = $1 AND upper(code) = upper($2) LIMIT 1",
            [formulaDeptScope, formulaCode]
          )
        ).rows[0];
        if (formula) {
          await tx.query(
            `UPDATE prep.formula
                SET name = $2, category = $3, output_item_id = $4, basis_qty = $5,
                    basis_uom = $6, shelf_life_days = $7, instructions = $8,
                    requires_qc = $9, incubation_days = $10,
                    status = 'ACTIVE', updated_at = now(), updated_by = $11
              WHERE id = $1`,
            [
              formula.id,
              formulaName,
              category,
              outItem.id,
              basisQty,
              outItem.base_uom,
              shelfLifeDays,
              instructions,
              requiresQc,
              incubationDays,
              actor.userId,
            ]
          );
          await tx.query("DELETE FROM prep.formula_line WHERE formula_id = $1", [formula.id]);
          updatedCount++;
        } else {
          formula = (
            await tx.query(
              `INSERT INTO prep.formula (
                 code, name, category, dept_scope, output_item_id, basis_qty, basis_uom,
                 shelf_life_days, requires_qc, instructions, status, created_by, updated_by, incubation_days
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'ACTIVE', $11, $11, $12)
               RETURNING id`,
              [
                formulaCode,
                formulaName,
                category,
                formulaDeptScope,
                outItem.id,
                basisQty,
                outItem.base_uom,
                shelfLifeDays,
                requiresQc,
                instructions,
                actor.userId,
                incubationDays,
              ]
            )
          ).rows[0];
          createdCount++;
        }

        let lineNo = 0;
        for (const l of lines) {
          const ingCode = normCode(l.ingredient_code || l.material_code || l["Mã nguyên liệu"]);
          if (!ingCode) continue;
          lineNo++;
          const ingName = normStr(l.ingredient_name || l.material_name || l["Tên nguyên liệu"], ingCode);
          const ingUom = normStr(l.ingredient_uom || l.unit || l["Đơn vị NL"], "mL");
          const ingItem = await ensureItemByCode(
            tx,
            actor,
            {
              code: ingCode,
              name: ingName,
              item_type: "REAGENT",
              base_uom: ingUom,
              preserve_existing_name: true,
            },
            uomCache
          );
          if (ingItem.id === outItem.id) {
            throw new Error(`Mã hóa chất đích (${outputCode}) không được trùng với nguyên liệu đầu vào (${ingCode})`);
          }
          const ingQty = Math.max(0.0001, normNum(l.ingredient_qty ?? l.ratio ?? l.qty ?? l["Lượng dùng"] ?? l["Tỷ lệ"], 1));
          await tx.query(
            `INSERT INTO prep.formula_line (formula_id, line_no, item_id, qty, uom)
             VALUES ($1, $2, $3, $4, $5)`,
            [formula.id, lineNo, ingItem.id, ingQty, ingItem.base_uom]
          );
        }
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (e: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        errors.push({ row_no: groupIdx, code: formulaCode, message: e?.message || String(e) });
      }
    }
    await normalizeFormulaOutputItems(tx);
  } else if (templateKey === "DEVICE_MODEL_BOM") {
    await authorizeAnywhereOneOf(tx, actor, [
      "device.model.manage",
      "device.order.manage",
      "device.assembly.execute",
      "rd.project.manage",
    ]);
    let lastMCode = "";
    let lastMName = "";
    const grouped = new Map<string, Record<string, unknown>[]>();
    for (const r of rawRows) {
      const explicitMCode = normCode(r.model_code || r["Mã Model Thiết bị"] || r["Mã thiết bị"] || r["Model"]);
      const rowMName = normStr(r.model_name || r["Tên thiết bị thương mại"] || r["Tên thiết bị"] || r["Tên máy"]);
      const hasPart = Boolean(normCode(r.part_code || r["Mã linh kiện"]));
      let mCode = explicitMCode;
      if (mCode) {
        lastMCode = mCode;
        if (rowMName) lastMName = rowMName;
      } else if (rowMName) {
        mCode = normCode(rowMName);
        lastMCode = mCode;
        lastMName = rowMName;
      } else if (hasPart && lastMCode) {
        mCode = lastMCode;
      }
      if (!mCode) continue;
      const hydrated = !explicitMCode && !rowMName && lastMName ? { ...r, model_name: lastMName } : r;
      const arr = grouped.get(mCode) ?? [];
      arr.push(hydrated);
      grouped.set(mCode, arr);
    }
    let groupIdx = 0;
    for (const [modelCode, lines] of grouped.entries()) {
      groupIdx++;
      const sp = `sp_dev_${groupIdx}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const first = lines[0];
        const modelName = normStr(first.model_name || first["Tên thiết bị thương mại"], modelCode);
        const category = normStr(first.category || first["Nhóm thiết bị"], "OTHER").toUpperCase();
        const validCats = [
          "THERMAL_CYCLER",
          "EXTRACTOR",
          "CENTRIFUGE",
          "SPIN_COLUMN_SYSTEM",
          "INCUBATOR",
          "SPECTROPHOTOMETER",
          "OTHER",
        ];
        const catEnum = validCats.includes(category) ? category : "OTHER";
        const warrantyMonths = Math.max(0, Math.round(normNum(first.warranty_months || first["Bảo hành (tháng)"], 24)));
        const price = normNum(first.price || first["Giá niêm yết (VNĐ)"], 35000000);
        const orgUnitId = await resolveOrgUnitId(tx, normStr(first.dept_code) || targetDeptCode || "P-DEVICE", orgCache);

        const modelItem = await ensureItemByCode(
          tx,
          actor,
          {
            code: modelCode,
            name: modelName,
            item_type: "DEVICE",
            base_uom: "pcs",
          },
          uomCache
        );

        let model = (
          await tx.query("SELECT id, current_revision_id FROM device.device_model WHERE upper(code) = upper($1) LIMIT 1", [modelCode])
        ).rows[0];
        if (model) {
          await tx.query(
            `UPDATE device.device_model
                SET name = $2, category = $3, warranty_months = $4, price = $5,
                    updated_at = now(), updated_by = $6
              WHERE id = $1`,
            [model.id, modelName, catEnum, warrantyMonths, price, actor.userId]
          );
          updatedCount++;
        } else {
          model = (
            await tx.query(
              `INSERT INTO device.device_model (
                 code, name, org_unit_id, item_id, category, warranty_months,
                 required_burn_in_hours, price, status, created_by, updated_by
               ) VALUES ($1, $2, $3, $4, $5, $6, 24, $7, 'COMMERCIAL', $8, $8)
               RETURNING id, current_revision_id`,
              [modelCode, modelName, orgUnitId, modelItem.id, catEnum, warrantyMonths, price, actor.userId]
            )
          ).rows[0];
          createdCount++;
        }

        let revId = model.current_revision_id as string | null;
        if (!revId) {
          const revRow = (
            await tx.query("SELECT id FROM device.model_revision WHERE model_id = $1 ORDER BY created_at DESC LIMIT 1", [model.id])
          ).rows[0];
          if (revRow) {
            revId = revRow.id;
          } else {
            const newRev = (
              await tx.query(
                `INSERT INTO device.model_revision (
                   model_id, revision, firmware_version, dmr_summary,
                   effectivity_type, status, released_by, released_at, created_by, updated_by
                 ) VALUES ($1, '1.0', 'v1.0', $2, 'IMMEDIATE', 'DRAFT', NULL, NULL, $3, $3)
                 RETURNING id`,
                [model.id, `Hồ sơ thiết kế chuẩn DMR cho ${modelName}`, actor.userId]
              )
            ).rows[0];
            revId = newRev.id;
            await tx.query("UPDATE device.device_model SET current_revision_id = $2 WHERE id = $1", [model.id, revId]);
          }
        }

        await tx.query("DELETE FROM device.model_bom_line WHERE revision_id = $1", [revId]);
        for (let idx = 0; idx < lines.length; idx++) {
          const l = lines[idx];
          const partCode = normCode(l.part_code || l["Mã linh kiện"]);
          const partName = normStr(l.part_name || l["Tên linh kiện"], partCode);
          if (!partCode) continue;
          const partItem = await ensureItemByCode(
            tx,
            actor,
            {
              code: partCode,
              name: partName,
              item_type: "COMPONENT",
              base_uom: normStr(l.uom || l["Đơn vị"], "pcs"),
            },
            uomCache
          );
          const qtyPerDevice = Math.max(0.001, normNum(l.qty_per_device || l["Định mức/máy"], 1));
          const stationRaw = normStr(l.station_code || l["Trạm lắp ráp"], "STATION_1_MECH").toUpperCase();
          const station = ["STATION_1_MECH", "STATION_2_PCB", "STATION_3_FW", "STATION_4_FQC"].includes(stationRaw)
            ? stationRaw
            : "STATION_1_MECH";
          await tx.query(
            `INSERT INTO device.model_bom_line (
               revision_id, line_no, component_item_id, qty_per_unit, uom,
               station_code, tracking_type, is_critical, notes
             ) VALUES ($1, $2, $3, $4, $5, $6, 'LOT', true, $7)`,
            [revId, idx + 1, partItem.id, qtyPerDevice, partItem.base_uom, station, normStr(l.notes || l["Ghi chú"]) || null]
          );
        }
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (e: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        errors.push({ row_no: groupIdx, code: modelCode, message: e?.message || String(e) });
      }
    }
  } else if (templateKey === "ROUTING_SOP") {
    await authorizeAnywhereOneOf(tx, actor, [
      "kit.bom.manage",
      "device.model.manage",
      "device.order.manage",
      "device.assembly.execute",
      "oligo.sop.manage",
      "prep.formula.manage",
      "rd.project.manage",
    ]);
    let lastRtCode = "";
    let lastRtName = "";
    let lastProdCode = "";
    let lastProdName = "";
    const grouped = new Map<string, Record<string, unknown>[]>();
    for (const r of rawRows) {
      const explicitRtCode = normCode(
        r.routing_code || r["Mã quy trình"] || r["Mã QTSX"] || r["Mã SOP"] || r["Mã quy trình SX"]
      );
      const rowRtName = normStr(
        r.routing_name || r["Tên quy trình / SOP"] || r["Tên quy trình"] || r["Tên QTSX"] || r["Tên SOP"]
      );
      const rowProdCode = normCode(
        r.product_code || r["Mã sản phẩm"] || r["Mã thiết bị"] || r["Mã Model"] || r["Model"] || r["Mã tủ"]
      );
      const rowProdName = normStr(
        r.product_name || r["Tên sản phẩm"] || r["Tên thiết bị"] || r["Tên Model"] || r["Tên tủ"] || r["Tên máy"]
      );
      const hasStepContent = Boolean(
        normStr(
          r.step_name ||
            r["Tên công đoạn"] ||
            r["Công đoạn"] ||
            r["Nội dung công đoạn"] ||
            r["Tên bước"] ||
            r.instructions ||
            r["Hướng dẫn thao tác SOP"] ||
            r["Hướng dẫn"] ||
            r["Mô tả thao tác"]
        )
      );

      let rtCode = explicitRtCode;
      if (!rtCode && (rowProdCode || rowRtName)) {
        rtCode = normCode(rowProdCode ? `RT-${rowProdCode}` : rowRtName);
      }
      if (rtCode) {
        lastRtCode = rtCode;
        if (rowRtName) lastRtName = rowRtName;
        if (rowProdCode) lastProdCode = rowProdCode;
        if (rowProdName) lastProdName = rowProdName;
      } else if (hasStepContent && lastRtCode) {
        rtCode = lastRtCode;
      }
      if (!rtCode) continue;

      const hydrated: Record<string, unknown> = {
        ...r,
        routing_code: rtCode,
        ...(rowRtName ? {} : lastRtName ? { routing_name: lastRtName } : {}),
        ...(rowProdCode ? {} : lastProdCode ? { product_code: lastProdCode } : {}),
        ...(rowProdName ? {} : lastProdName ? { product_name: lastProdName } : {}),
      };
      const arr = grouped.get(rtCode) ?? [];
      arr.push(hydrated);
      grouped.set(rtCode, arr);
    }
    let groupIdx = 0;
    for (const [routingCode, steps] of grouped.entries()) {
      groupIdx++;
      const sp = `sp_rt_${groupIdx}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const first = steps[0];
        const routingName = normStr(
          first.routing_name || first["Tên quy trình / SOP"] || first["Tên quy trình"] || first["Tên QTSX"] || first["Tên SOP"],
          `Quy trình ${routingCode}`
        );
        const productCode = normCode(
          first.product_code || first["Mã sản phẩm"] || first["Mã thiết bị"] || first["Mã Model"] || first["Model"] || first["Mã tủ"],
          `${routingCode}-PRD`
        );
        const productName = normStr(
          first.product_name || first["Tên sản phẩm"] || first["Tên thiết bị"] || first["Tên Model"] || first["Tên tủ"] || first["Tên máy"],
          routingName
        );
        const effectiveDeptCode = (normStr(first.dept_code || first["Mã phòng"]) || targetDeptCode || "P-KIT").toUpperCase();
        const isDeviceRouting = effectiveDeptCode === "P-DEVICE" || effectiveDeptCode === "KTCN";
        const orgUnitId = await resolveOrgUnitId(tx, isDeviceRouting ? "P-DEVICE" : effectiveDeptCode, orgCache);

        const prodItem = await ensureItemByCode(
          tx,
          actor,
          {
            code: productCode,
            name: productName,
            item_type: isDeviceRouting ? "DEVICE" : "FINISHED_KIT",
            base_uom: isDeviceRouting ? "pcs" : "kit",
          },
          uomCache
        );

        let routing = (await tx.query("SELECT id FROM kit.routing WHERE upper(code) = upper($1) LIMIT 1", [routingCode])).rows[0];
        if (routing) {
          await tx.query(
            `UPDATE kit.routing
                SET name = $2, org_unit_id = $3, product_item_id = $4, status = 'DRAFT',
                    updated_at = now(), updated_by = $5
              WHERE id = $1`,
            [routing.id, routingName, orgUnitId, prodItem.id, actor.userId]
          );
          await tx.query("DELETE FROM kit.routing_step WHERE routing_id = $1", [routing.id]);
          updatedCount++;
        } else {
          const nextVer = Number(
            (await tx.query("SELECT coalesce(max(routing_version), 0) + 1 AS v FROM kit.routing WHERE product_item_id = $1", [prodItem.id])).rows[0]?.v ?? 1
          );
          routing = (
            await tx.query(
              `INSERT INTO kit.routing (
                 code, org_unit_id, product_item_id, routing_version, name,
                 status, approved_by, approved_at, created_by, updated_by
               ) VALUES ($1, $2, $3, $6, $4, 'DRAFT', NULL, NULL, $5, $5)
               RETURNING id`,
              [routingCode, orgUnitId, prodItem.id, routingName, actor.userId, nextVer]
            )
          ).rows[0];
          createdCount++;
        }

        const stageLabelsForDevice: string[] = [];
        for (let idx = 0; idx < steps.length; idx++) {
          const s = steps[idx];
          const stepNo = Math.max(
            1,
            Math.round(normNum(s.step_no || s["Thứ tự bước"] || s["STT"] || s["Bước"] || s["Bước số"], (idx + 1) * 10))
          );
          const stepCode = normCode(s.step_code || s["Mã công đoạn"] || s["Mã bước"], `STEP-${stepNo}`);
          const stepName = normStr(
            s.step_name || s["Tên công đoạn"] || s["Công đoạn"] || s["Nội dung công đoạn"] || s["Tên bước"],
            `Công đoạn ${stepNo}`
          );
          const instructions = normStr(
            s.instructions || s["Hướng dẫn thao tác SOP"] || s["Hướng dẫn"] || s["Mô tả thao tác"] || s["Nội dung thực hiện"],
            stepName
          );
          const stdMinutes = Math.max(
            1,
            Math.round(normNum(s.std_minutes || s["Thời gian chuẩn (phút)"] || s["Thời gian (phút)"] || s["Định mức thời gian"], 30))
          );
          const qcGate = ["Y", "YES", "TRUE", "1", "CÓ"].includes(
            normStr(s.ipqc_required || s["Yêu cầu IPQC"] || s["IPQC"] || s["Kiểm tra QC"], "Y").toUpperCase()
          );
          const workCenter = normStr(
            s.work_center || s["Phòng / Khu vực"] || s["Trạm lắp ráp"] || s["Khu vực"] || s["Tổ / Trạm"],
            isDeviceRouting ? "Xưởng Lắp Ráp Thiết Bị KTCN" : "Phòng Sạch Sản Xuất"
          );

          stageLabelsForDevice.push(
            instructions && instructions !== stepName
              ? `${idx + 1}. ${stepName} — ${instructions}`
              : `${idx + 1}. ${stepName}`
          );

          await tx.query(
            `INSERT INTO kit.routing_step (
               routing_id, seq, step_code, step_name, category, work_center, instructions,
               std_duration_min, is_qc, requires_check_signature, step_function, functional_flags
             ) VALUES ($1, $2, $3, $4, 'FORMULATION', $5, $6, $7, $8, true, 'FORMULATION_MIXING', $9::jsonb)`,
            [
              routing.id,
              stepNo,
              stepCode,
              stepName,
              workCenter,
              instructions,
              stdMinutes,
              qcGate,
              JSON.stringify({
                qc_gate: qcGate,
                dual_sign: true,
                require_line_clearance: idx === 0,
                require_material_scan: true,
                require_env_log: true,
              }),
            ]
          );
        }

        // Nếu là quy trình sản xuất của Phòng Kỹ thuật – Thiết bị (P-DEVICE), đồng bộ luôn vào device.device_model.production_stages
        if (isDeviceRouting && stageLabelsForDevice.length > 0) {
          const existingModel = (
            await tx.query("SELECT id FROM device.device_model WHERE upper(code) = upper($1) LIMIT 1", [productCode])
          ).rows[0];
          if (existingModel) {
            await tx.query(
              `UPDATE device.device_model
                  SET production_stages = $2::jsonb, updated_at = now(), updated_by = $3
                WHERE id = $1`,
              [existingModel.id, JSON.stringify(stageLabelsForDevice), actor.userId]
            );
          } else {
            await tx.query(
              `INSERT INTO device.device_model (
                 code, name, org_unit_id, item_id, category, warranty_months,
                 required_burn_in_hours, price, production_stages, status, created_by, updated_by
               ) VALUES ($1, $2, $3, $4, 'OTHER', 24, 24, 0, $5::jsonb, 'COMMERCIAL', $6, $6)
               ON CONFLICT DO NOTHING`,
              [productCode, productName, orgUnitId, prodItem.id, JSON.stringify(stageLabelsForDevice), actor.userId]
            );
          }
        }
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (e: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        errors.push({ row_no: groupIdx, code: routingCode, message: e?.message || String(e) });
      }
    }
  } else if (templateKey === "QC_METHOD_SPEC") {
    await authorizeAnywhere(tx, actor, "qms.spec.manage");
    for (let i = 0; i < rawRows.length; i++) {
      const r = rawRows[i];
      const sp = `sp_qc_${i}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const methodCode = normCode(r.method_code || r["Mã phương pháp QC"]);
        const methodName = normStr(r.method_name || r["Tên phương pháp / Tiêu chuẩn QC"]);
        if (!methodCode || !methodName) {
          throw new Error("Thiếu Mã phương pháp QC (method_code) hoặc Tên phương pháp (method_name)");
        }
        const rawCat = normStr(r.category || r["Nhóm phương pháp"], "QPCR_ASSAY").toUpperCase();
        const validCats = [
          "QPCR_ASSAY",
          "HPLC_CHROMATOGRAPHY",
          "PAGE_ELECTROPHORESIS",
          "UV_VIS_OD",
          "ELECTRICAL_SAFETY",
          "MECHANICAL_DIMENSIONAL",
          "PHYSICOCHEMICAL",
        ];
        const category = validCats.includes(rawCat) ? rawCat : "QPCR_ASSAY";
        const instrument = normStr(r.instrument_type || r["Thiết bị đo"], "Hệ thống Real-time PCR / Đo quang");
        const principle = normStr(r.principle || r["Nguyên lý & Quy trình"], methodName);
        const suitability = normStr(r.suitability_criteria || r["Tiêu chuẩn chấp nhận (SST)"], "Đạt yêu cầu TCCS / ISO 13485");

        const existingMethod = (
          await tx.query("SELECT id FROM qms.qc_method WHERE upper(code) = upper($1) LIMIT 1", [methodCode])
        ).rows[0];
        if (existingMethod) {
          await tx.query(
            `UPDATE qms.qc_method
                SET name = $2, category = $3, instrument_type = $4,
                    principle = $5, suitability_criteria = $6, updated_at = now(), updated_by = $7
              WHERE id = $1`,
            [existingMethod.id, methodName, category, instrument, principle, suitability, actor.userId]
          );
          updatedCount++;
        } else {
          await tx.query(
            `INSERT INTO qms.qc_method (
               code, version_no, name, category, instrument_type,
               principle, suitability_criteria, status, created_by, updated_by
             ) VALUES ($1, 1, $2, $3, $4, $5, $6, 'EFFECTIVE', $7, $7)`,
            [methodCode, methodName, category, instrument, principle, suitability, actor.userId]
          );
          createdCount++;
        }
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (e: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        errors.push({ row_no: i + 1, code: normStr(r.method_code), message: e?.message || String(e) });
      }
    }
  } else if (templateKey === "QC_SPECS") {
    await authorizeAnywhere(tx, actor, "qms.spec.manage");

    const normalizeAppliesTo = (raw: string): "ITEM" | "RECEIPT" | "PRODUCT" | "OLIGO" | "DEVICE_MODEL" => {
      const u = normStr(raw, "PRODUCT")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/đ/gi, "d")
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, "_");
      if (u.includes("DEVICE") || u.includes("MODEL") || u.includes("THIET_BI")) return "DEVICE_MODEL";
      if (u.includes("OLIGO")) return "OLIGO";
      if (u.includes("RECEIPT") || u.includes("IQC") || u.includes("DAU_VAO") || u.includes("NHAP_KHO")) return "RECEIPT";
      if (u === "ITEM" || u.includes("VAT_TU") || u.includes("NGUYEN_LIEU")) return "ITEM";
      return "PRODUCT";
    };

    const normalizeValueType = (raw: string, hasLimits: boolean): "NUMERIC" | "TEXT" | "PASS_FAIL" => {
      const u = normStr(raw, "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/đ/gi, "d")
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, "_");
      if (u.includes("NUM") || u === "SO" || u.includes("DINH_LUONG")) return "NUMERIC";
      if (u.includes("TEXT") || u.includes("MO_TA") || u.includes("CHU") || u.includes("DINH_TINH")) return "TEXT";
      if (u.includes("PASS") || u.includes("FAIL") || u.includes("DAT")) return "PASS_FAIL";
      return hasLimits ? "NUMERIC" : "PASS_FAIL";
    };

    const parseOptionalNum = (v: unknown): number | null => {
      if (v === null || v === undefined || String(v).trim() === "") return null;
      const cleaned = String(v).trim().replace(/,/g, ".");
      const n = Number(cleaned);
      return Number.isFinite(n) ? n : null;
    };

    const parseIsCritical = (v: unknown): boolean => {
      const u = normStr(v, "CO")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toUpperCase();
      if (!u) return true;
      if (["KHONG", "NO", "FALSE", "0", "N", "K"].includes(u)) return false;
      return true;
    };

    const groups = new Map<string, { firstRow: number; rows: Record<string, any>[] }>();
    let lastSpecCode = "";
    for (let i = 0; i < rawRows.length; i++) {
      const r = rawRows[i];
      let code = normCode(r.spec_code || r["Mã tiêu chuẩn"]);
      if (!code && lastSpecCode && normStr(r.param_name || r["Tên chỉ tiêu"])) {
        code = lastSpecCode;
      }
      if (!code) {
        errors.push({ row_no: i + 1, code: "", message: "Thiếu Mã tiêu chuẩn (spec_code)" });
        continue;
      }
      lastSpecCode = code;
      if (!groups.has(code)) groups.set(code, { firstRow: i + 1, rows: [] });
      groups.get(code)!.rows.push(r);
    }

    let groupIdx = 0;
    for (const [specCode, group] of groups.entries()) {
      groupIdx++;
      const sp = `sp_qcspec_${groupIdx}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const first = group.rows[0];
        const specName = normStr(
          group.rows.map((x) => normStr(x.spec_name || x["Tên tiêu chuẩn"])).find(Boolean),
          specCode
        );
        const appliesToRaw =
          group.rows.map((x) => normStr(x.applies_to || x["Áp dụng cho"])).find(Boolean) || "PRODUCT";
        const appliesTo = normalizeAppliesTo(appliesToRaw);
        const notes =
          group.rows.map((x) => normStr(x.notes || x["Ghi chú tiêu chuẩn"] || x["Ghi chú"])).find(Boolean) || null;

        // Collect all linked item codes across rows of this spec
        const rawItemCodes = Array.from(
          new Set(
            group.rows
              .flatMap((x) =>
                normStr(x.item_codes || x["Mã SP / Vật tư gắn"] || x["Mã vật tư"] || x["Mã sản phẩm"])
                  .split(/[,;\n|]+/)
                  .map((s) => s.trim())
                  .filter(Boolean)
              )
          )
        );

        const resolvedItemIds: string[] = [];
        const missingItemCodes: string[] = [];
        for (const ic of rawItemCodes) {
          const itemRow = (
            await tx.query(
              `SELECT id
                 FROM master.item
                WHERE status = 'ACTIVE'
                  AND (
                    upper(code) = upper($1)
                    OR upper(coalesce(kd_item_code, '')) = upper($1)
                    OR upper(regexp_replace(code, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace($1, '[^A-Za-z0-9]', '', 'g'))
                  )
                ORDER BY (upper(code) = upper($1)) DESC
                LIMIT 1`,
              [ic]
            )
          ).rows[0] as { id: string } | undefined;
          if (itemRow?.id) {
            if (!resolvedItemIds.includes(itemRow.id)) resolvedItemIds.push(itemRow.id);
          } else if (appliesTo === "DEVICE_MODEL") {
            const devRow = (
              await tx.query(
                `SELECT item_id
                   FROM device.device_model
                  WHERE item_id IS NOT NULL
                    AND (
                      upper(code) = upper($1)
                      OR upper(regexp_replace(code, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace($1, '[^A-Za-z0-9]', '', 'g'))
                    )
                  LIMIT 1`,
                [ic]
              )
            ).rows[0] as { item_id: string } | undefined;
            if (devRow?.item_id && !resolvedItemIds.includes(devRow.item_id)) {
              resolvedItemIds.push(devRow.item_id);
            } else {
              missingItemCodes.push(ic);
            }
          } else {
            missingItemCodes.push(ic);
          }
        }
        if (missingItemCodes.length > 0 && resolvedItemIds.length === 0 && rawItemCodes.length > 0) {
          throw new Error(`Không tìm thấy mã SP/Vật tư trong hệ thống: ${missingItemCodes.join(", ")}`);
        }

        // Parse parameters
        const parsedParams: {
          name: string;
          method: string | null;
          value_type: "NUMERIC" | "TEXT" | "PASS_FAIL";
          unit: string | null;
          lower_limit: number | null;
          upper_limit: number | null;
          target: string | null;
          is_critical: boolean;
        }[] = [];

        for (const r of group.rows) {
          const paramName = normStr(r.param_name || r["Tên chỉ tiêu"]);
          if (!paramName) continue;
          const lower = parseOptionalNum(r.lower_limit ?? r["Giới hạn dưới (Min)"] ?? r["Min"]);
          const upper = parseOptionalNum(r.upper_limit ?? r["Giới hạn trên (Max)"] ?? r["Max"]);
          const valueType = normalizeValueType(
            normStr(r.value_type || r["Kiểu đánh giá"]),
            lower !== null || upper !== null
          );
          if (valueType === "NUMERIC" && lower !== null && upper !== null && lower > upper) {
            throw new Error(`Chỉ tiêu "${paramName}": Giới hạn dưới (${lower}) lớn hơn giới hạn trên (${upper})`);
          }
          parsedParams.push({
            name: paramName,
            method: normStr(r.method || r["Phương pháp (SOP QC)"] || r["Phương pháp"]) || null,
            value_type: valueType,
            unit: normStr(r.unit || r["Đơn vị"]) || null,
            lower_limit: valueType === "NUMERIC" ? lower : null,
            upper_limit: valueType === "NUMERIC" ? upper : null,
            target: normStr(r.target || r["Yêu cầu kỹ thuật / Đích"] || r["Yêu cầu"]) || null,
            is_critical: parseIsCritical(r.is_critical ?? r["Bắt buộc"]),
          });
        }

        if (parsedParams.length === 0) {
          throw new Error(`Tiêu chuẩn "${specCode}" chưa có chỉ tiêu kiểm nghiệm nào (thiếu Tên chỉ tiêu / param_name)`);
        }

        const primaryItemId = resolvedItemIds[0] ?? null;

        const existingSpec = (
          await tx.query(
            `SELECT id, item_id, status
               FROM qms.qc_spec
              WHERE upper(code) = upper($1)
              ORDER BY (status = 'EFFECTIVE') DESC, spec_version DESC
              LIMIT 1`,
            [specCode]
          )
        ).rows[0] as { id: string; item_id: string | null; status: string } | undefined;

        let specId: string;
        if (existingSpec) {
          specId = existingSpec.id;
          await tx.query(
            `UPDATE qms.qc_spec
                SET name = $2,
                    applies_to = $3,
                    item_id = COALESCE($4, item_id),
                    notes = COALESCE($5, notes),
                    status = 'EFFECTIVE',
                    effective_at = COALESCE(effective_at, now()),
                    version = version + 1,
                    updated_at = now(),
                    updated_by = $6
              WHERE id = $1`,
            [specId, specName, appliesTo, primaryItemId, notes, actor.userId]
          );

          // Check if any QC results already reference this spec's parameters
          const hasResults =
            ((
              await tx.query(
                `SELECT 1
                   FROM qms.qc_result qr
                   JOIN qms.qc_spec_parameter sp ON sp.id = qr.parameter_id
                  WHERE sp.spec_id = $1
                  LIMIT 1`,
                [specId]
              )
            ).rowCount ?? 0) > 0;

          if (!hasResults) {
            await tx.query("DELETE FROM qms.qc_spec_parameter WHERE spec_id = $1", [specId]);
            let seq = 0;
            for (const p of parsedParams) {
              await tx.query(
                `INSERT INTO qms.qc_spec_parameter
                   (spec_id, seq, name, method, unit, value_type, lower_limit, upper_limit, target, is_critical)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
                [specId, ++seq, p.name, p.method, p.unit, p.value_type, p.lower_limit, p.upper_limit, p.target, p.is_critical]
              );
            }
          } else {
            const existingParams = (
              await tx.query("SELECT id, name, seq FROM qms.qc_spec_parameter WHERE spec_id = $1 ORDER BY seq", [specId])
            ).rows as { id: string; name: string; seq: number }[];
            const byName = new Map<string, string>();
            let maxSeq = 0;
            for (const ep of existingParams) {
              byName.set(ep.name.trim().toLowerCase(), ep.id);
              if (Number(ep.seq) > maxSeq) maxSeq = Number(ep.seq);
            }
            for (const p of parsedParams) {
              const existParamId = byName.get(p.name.trim().toLowerCase());
              if (existParamId) {
                await tx.query(
                  `UPDATE qms.qc_spec_parameter
                      SET method = $2, unit = $3, value_type = $4, lower_limit = $5,
                          upper_limit = $6, target = $7, is_critical = $8
                    WHERE id = $1`,
                  [existParamId, p.method, p.unit, p.value_type, p.lower_limit, p.upper_limit, p.target, p.is_critical]
                );
              } else {
                await tx.query(
                  `INSERT INTO qms.qc_spec_parameter
                     (spec_id, seq, name, method, unit, value_type, lower_limit, upper_limit, target, is_critical)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
                  [specId, ++maxSeq, p.name, p.method, p.unit, p.value_type, p.lower_limit, p.upper_limit, p.target, p.is_critical]
                );
              }
            }
          }

          for (const iid of resolvedItemIds) {
            await tx.query(
              "INSERT INTO qms.qc_spec_item (spec_id, item_id) VALUES ($1, $2) ON CONFLICT (spec_id, item_id) DO NOTHING",
              [specId, iid]
            );
          }
          if (appliesTo === "DEVICE_MODEL") {
            await syncDeviceModelsWithSpecItems(tx, specId);
          }
          updatedCount++;
        } else {
          const inserted = (
            await tx.query(
              `INSERT INTO qms.qc_spec
                 (code, spec_version, name, applies_to, item_id, notes, status, effective_at, created_by, updated_by)
               VALUES ($1, 1, $2, $3, $4, $5, 'EFFECTIVE', now(), $6, $6)
               RETURNING id`,
              [specCode, specName, appliesTo, primaryItemId, notes, actor.userId]
            )
          ).rows[0] as { id: string };
          specId = inserted.id;

          for (const iid of resolvedItemIds) {
            await tx.query(
              "INSERT INTO qms.qc_spec_item (spec_id, item_id) VALUES ($1, $2) ON CONFLICT (spec_id, item_id) DO NOTHING",
              [specId, iid]
            );
          }
          let seq = 0;
          for (const p of parsedParams) {
            await tx.query(
              `INSERT INTO qms.qc_spec_parameter
                 (spec_id, seq, name, method, unit, value_type, lower_limit, upper_limit, target, is_critical)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
              [specId, ++seq, p.name, p.method, p.unit, p.value_type, p.lower_limit, p.upper_limit, p.target, p.is_critical]
            );
          }
          if (appliesTo === "DEVICE_MODEL") {
            await syncDeviceModelsWithSpecItems(tx, specId);
          }
          createdCount++;
        }

        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (e: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        errors.push({ row_no: group.firstRow, code: specCode, message: e?.message || String(e) });
      }
    }
  } else if (templateKey === "RD_PROJECT_WBS") {
    await authorizeAnywhere(tx, actor, "rd.project.manage");
    for (let i = 0; i < rawRows.length; i++) {
      const r = rawRows[i];
      const sp = `sp_rd_${i}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const projCode = normCode(r.project_code || r["Mã dự án R&D"]);
        const projName = normStr(r.project_name || r["Tên dự án R&D"]);
        const taskTitle = normStr(r.task_title || r["Nội dung công việc WBS"]);
        if (!projCode || !projName || !taskTitle) {
          throw new Error("Thiếu Mã dự án, Tên dự án hoặc Nội dung công việc WBS");
        }
        const orgUnitId = await resolveOrgUnitId(tx, "P-RD");
        const leaderName = normStr(r.leader_name || r["Chủ nhiệm đề tài"], actorDisplayName);

        let proj = (await tx.query("SELECT id FROM rd.project WHERE upper(code) = upper($1) LIMIT 1", [projCode])).rows[0];
        if (!proj) {
          let tpl = (await tx.query("SELECT id FROM rd.gate_template ORDER BY created_at LIMIT 1")).rows[0];
          if (!tpl) {
            tpl = (
              await tx.query(
                `INSERT INTO rd.gate_template (code, name, domain, status)
                 VALUES ('TPL-IVD-STD', 'Khung 5 Cổng Stage-Gate Chuẩn IVD', 'KIT', 'ACTIVE')
                 ON CONFLICT (code) DO UPDATE SET status = 'ACTIVE'
                 RETURNING id`
              )
            ).rows[0];
          }
          proj = (
            await tx.query(
              `INSERT INTO rd.project (
                 code, name, owner_org_unit_id, target_domain, ivd_class,
                 leader_id, leader_name_override, gate_template_id, current_stage,
                 status, project_type, budget_amount, created_by, updated_by
               ) VALUES ($1, $2, $3, $4, 'CLASS_B', $5, $6, $7, 'G1_FEASIBILITY', 'ACTIVE', 'NEW_PRODUCT', $8, $5, $5)
               RETURNING id`,
              [
                projCode,
                projName,
                orgUnitId,
                normStr(r.target_domain, "KIT").toUpperCase(),
                actor.userId,
                leaderName,
                tpl.id,
                normNum(r.budget_amount, 60000000),
              ]
            )
          ).rows[0];
        }

        const taskCode = normCode(r.task_code || r["Mã việc WBS"], `${projCode}-WBS-${String(i + 1).padStart(2, "0")}`);
        const gateNo = Math.min(4, Math.max(0, Math.round(normNum(r.gate_no ?? r["Cổng Gate"], 1))));
        const assigneeName = normStr(r.assignee_name || r["Nghiên cứu viên phụ trách"], leaderName);
        const dueDate = normDate(r.due_date || r["Hạn hoàn thành"]);
        const statusRaw = normStr(r.status || r["Trạng thái"], "IN_PROGRESS").toUpperCase();
        const status = ["TODO", "IN_PROGRESS", "DONE", "BLOCKED"].includes(statusRaw) ? statusRaw : "IN_PROGRESS";
        const progressPct = Math.min(100, Math.max(0, Math.round(normNum(r.progress_pct, status === "DONE" ? 100 : 50))));
        const resultSummary = normStr(r.result_summary || r["Tóm tắt kết quả"]) || null;
        const protocolSummary = normStr(r.protocol_summary || r["Phương pháp thực nghiệm"]) || null;
        const verdictRaw = normStr(r.outcome_verdict || r["Đánh giá kết luận"], resultSummary ? "PASS" : "PENDING").toUpperCase();
        const verdict = ["PENDING", "PASS", "OPTIMIZE", "FAIL"].includes(verdictRaw) ? verdictRaw : "PASS";

        const existingTask = (
          await tx.query("SELECT id FROM rd.project_task WHERE project_id = $1 AND upper(code) = upper($2) LIMIT 1", [
            proj.id,
            taskCode,
          ])
        ).rows[0];

        if (existingTask) {
          await tx.query(
            `UPDATE rd.project_task
                SET gate_no = $2, title = $3, assignee_name = $4, due_date = $5,
                    status = $6, progress_pct = $7, protocol_summary = COALESCE($8, protocol_summary),
                    result_summary = COALESCE($9, result_summary), outcome_verdict = $10, updated_at = now()
              WHERE id = $1`,
            [existingTask.id, gateNo, taskTitle, assigneeName, dueDate, status, progressPct, protocolSummary, resultSummary, verdict]
          );
          updatedCount++;
        } else {
          await tx.query(
            `INSERT INTO rd.project_task (
               project_id, code, gate_no, title, assignee_name, due_date,
               status, progress_pct, protocol_summary, result_summary, outcome_verdict, created_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [
              proj.id,
              taskCode,
              gateNo,
              taskTitle,
              assigneeName,
              dueDate,
              status,
              progressPct,
              protocolSummary,
              resultSummary,
              verdict,
              actor.userId,
            ]
          );
          createdCount++;
        }
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (e: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        errors.push({ row_no: i + 1, code: normStr(r.task_code || r.project_code), message: e?.message || String(e) });
      }
    }
  } else if (templateKey === "OLIGO_POST_METHOD") {
    await authorizeAnywhereOneOf(tx, actor, ["oligo.sop.manage", "oligo.post.manage", "oligo.sop.edit"]);
    let lastCategory = "";
    let lastMethodName = "";
    const grouped = new Map<string, Record<string, unknown>[]>();
    for (const r of rawRows) {
      const cat = normStr(r.category || r["Nhóm bước"] || r["Phân loại"] || r["Nhóm"]);
      const name = normStr(r.method_name || r.name || r["Tên phương pháp"]);
      const hasFieldData = Boolean(
        normStr(
          r.field_label ||
            r["Tên thông số"] ||
            r["Thông số"] ||
            r["Hóa chất / Thông số"] ||
            r.field_key ||
            r["Mã trường"] ||
            r.item_code ||
            r.reagent_code ||
            r["Mã hóa chất"]
        )
      );
      if (!name && !hasFieldData) continue;
      const effectiveCat = (cat || lastCategory || "Tinh sạch").slice(0, 150);
      const effectiveName = (name || lastMethodName).slice(0, 300);
      if (cat) lastCategory = effectiveCat;
      if (name) lastMethodName = effectiveName;
      if (!effectiveName) continue;
      const gKey = `${effectiveCat.toLowerCase()}::${effectiveName.toLowerCase()}`;
      const arr = grouped.get(gKey) ?? [];
      arr.push({ ...r, __category: effectiveCat, __method_name: effectiveName });
      grouped.set(gKey, arr);
    }

    let groupIdx = 0;
    for (const rows of grouped.values()) {
      groupIdx++;
      const first = rows[0];
      const category = String(first.__category);
      const methodName = String(first.__method_name);
      const sp = `sp_om_${groupIdx}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const kind = resolveMethodStepKind(normStr(first.kind || first["Loại bước"] || first["Vai trò"]), category);
        const thRaw = normNum(first.target_hours ?? first["Định mức giờ"] ?? first["Thời gian chuẩn (giờ)"], 0);
        const target_hours = thRaw > 0 ? Math.min(1000, thRaw) : null;
        const statusStr = stripViAccents(normStr(first.status || first["Trạng thái"], "ACTIVE")).toUpperCase();
        const status = statusStr === "INACTIVE" || statusStr.includes("NGUNG") ? "INACTIVE" : "ACTIVE";

        const usedKeys = new Set<string>();
        const fields: StepField[] = [];
        for (let idx = 0; idx < rows.length; idx++) {
          const row = rows[idx];
          const rawItemCode = normCode(row.item_code || row.reagent_code || row["Mã hóa chất"] || row["Mã vật tư"]);
          const rawLabel = normStr(row.field_label || row["Tên thông số"] || row["Thông số"] || row["Hóa chất / Thông số"]);
          const rawKey = normStr(row.field_key || row["Mã trường"]);
          if (!rawLabel && !rawItemCode && !rawKey) continue;

          const fType = mapMethodFieldType(
            normStr(row.field_type || row["Loại thông số"] || row["Kiểu"]),
            Boolean(rawItemCode)
          );
          const label = (rawLabel || rawItemCode || rawKey).slice(0, 200);
          const key = toMethodFieldKey(rawKey || label, idx, usedKeys);
          const required = parseBoolFlag(row.required ?? row["Bắt buộc"], true);

          if (fType === "REAGENT") {
            if (!rawItemCode) {
              throw new Error(`Thông số hóa chất "${label}" thiếu Mã hóa chất (item_code)`);
            }
            const rawUom = normStr(row.uom || row.unit || row["Đơn vị"] || row["Đơn vị tính"], "mL");
            const itemRes = await ensureItemByCode(
              tx,
              actor,
              {
                code: rawItemCode,
                name: label || rawItemCode,
                item_type: isConsumableFieldType(normStr(row.field_type || row["Loại thông số"] || row["Kiểu"])) ? "CONSUMABLE" : "REAGENT",
                base_uom: rawUom,
              },
              uomCache
            );
            const defQtyRaw = row.default_qty ?? row["Định mức / mẫu"] ?? row["Định mức"];
            const default_qty =
              defQtyRaw !== undefined && defQtyRaw !== null && String(defQtyRaw).trim() !== ""
                ? Math.max(0, normNum(defQtyRaw, 0))
                : null;
            fields.push({
              key,
              label,
              type: "REAGENT",
              unit: itemRes.base_uom.slice(0, 20),
              required,
              item_id: itemRes.id,
              default_qty,
              uom: itemRes.base_uom.slice(0, 20),
            });
          } else if (fType === "EQUIPMENT") {
            let default_asset_id: string | null = null;
            let equipment_category: string | null =
              normStr(row.equipment_category || row["Nhóm thiết bị"]) || null;
            if (rawItemCode) {
              const matchedAsset = (
                await tx.query(
                  "SELECT id, equipment_category, name FROM asset.asset WHERE upper(code) = upper($1) LIMIT 1",
                  [rawItemCode]
                )
              ).rows[0];
              if (matchedAsset) {
                default_asset_id = String(matchedAsset.id);
                equipment_category =
                  equipment_category ||
                  (matchedAsset.equipment_category ? String(matchedAsset.equipment_category) : null);
              }
            }
            const unit = normStr(row.unit || row.uom || row["Đơn vị"]) || (rawItemCode || null);
            fields.push({
              key,
              label,
              type: "EQUIPMENT",
              unit: unit ? unit.slice(0, 20) : null,
              required,
              equipment_category,
              default_asset_id,
            });
          } else {
            const unit = normStr(row.unit || row.uom || row["Đơn vị"]) || null;
            fields.push({
              key,
              label,
              type: fType,
              unit: unit ? unit.slice(0, 20) : null,
              required,
            });
          }
        }

        let existing = (
          await tx.query(
            "SELECT id, version FROM oligo.ps_method WHERE lower(trim(category)) = lower(trim($1)) AND lower(trim(name)) = lower(trim($2)) LIMIT 1",
            [category, methodName]
          )
        ).rows[0];
        if (!existing && methodName.length > 100) {
          existing = (
            await tx.query(
              "SELECT id, version FROM oligo.ps_method WHERE lower(trim(category)) = lower(trim($1)) AND length(name) = 100 AND lower(name) = lower($2) LIMIT 1",
              [category, methodName.slice(0, 100)]
            )
          ).rows[0];
        }
        await saveMethod(tx, actor, existing?.id ?? null, {
          category,
          name: methodName,
          kind,
          target_hours,
          fields,
          status,
          ...(existing ? { version: existing.version, reason: `Nhập Excel (${fileName})` } : {}),
        });
        if (existing) updatedCount++;
        else createdCount++;
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (e: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        errors.push({ row_no: groupIdx, code: methodName, message: e?.message || String(e) });
      }
    }
  } else if (templateKey === "OLIGO_POST_WORKFLOW") {
    await authorizeAnywhereOneOf(tx, actor, ["oligo.sop.manage", "oligo.post.manage", "oligo.sop.edit"]);
    let lastWfName = "";
    const grouped = new Map<string, Record<string, unknown>[]>();
    for (const r of rawRows) {
      const wfName = normStr(r.workflow_name || r.name || r["Tên quy trình"] || r["Tên quy trình SOP"]);
      const mName = normStr(r.method_name || r["Phương pháp"] || r["Tên phương pháp"]);
      if (!wfName && !mName) continue;
      const effectiveWfName = (wfName || lastWfName).slice(0, 300);
      if (wfName) lastWfName = effectiveWfName;
      if (!effectiveWfName) continue;
      const arr = grouped.get(effectiveWfName) ?? [];
      arr.push(r);
      grouped.set(effectiveWfName, arr);
    }

    const allMethods = (
      await tx.query("SELECT id, category, name, kind, status FROM oligo.ps_method ORDER BY category, name")
    ).rows as { id: string; category: string; name: string; kind: string; status: string }[];

    let groupIdx = 0;
    for (const [wfName, rawSteps] of grouped.entries()) {
      groupIdx++;
      const sp = `sp_ow_${groupIdx}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const sortedSteps = rawSteps
          .map((r, idx) => ({
            r,
            idx,
            order: normNum(r.step_order ?? r["Thứ tự bước"] ?? r["Bước số"], idx + 1),
          }))
          .sort((a, b) => a.order - b.order || a.idx - b.idx);

        const first = rawSteps[0];
        const description = normStr(first.description || first["Mô tả"]) || null;
        const purifications = parsePurificationList(
          first.purifications || first["Áp dụng tinh sạch"] || first["Hình thức tinh sạch"]
        );
        const statusStr = stripViAccents(normStr(first.status || first["Trạng thái"], "ACTIVE")).toUpperCase();
        const status = statusStr === "INACTIVE" || statusStr.includes("NGUNG") ? "INACTIVE" : "ACTIVE";

        const steps: { method_id: string; name?: string | null }[] = [];
        for (const item of sortedSteps) {
          const mName = normStr(item.r.method_name || item.r["Phương pháp"] || item.r["Tên phương pháp"]);
          if (!mName) continue;
          const mCat = normStr(item.r.method_category || item.r["Nhóm bước"] || item.r["Phân loại"]);
          const mNameLower = mName.toLowerCase();
          const mCatLower = mCat.toLowerCase();
          const mNameStripped = stripViAccents(mName).toLowerCase();

          let found = mCat
            ? allMethods.find(
                (m) => m.category.trim().toLowerCase() === mCatLower && m.name.trim().toLowerCase() === mNameLower
              )
            : undefined;
          if (!found) {
            found = allMethods.find((m) => m.name.trim().toLowerCase() === mNameLower);
          }
          if (!found) {
            found = allMethods.find((m) => stripViAccents(m.name.trim()).toLowerCase() === mNameStripped);
          }
          if (!found) {
            throw new Error(
              `Không tìm thấy phương pháp "${mName}" trong Thư viện SOP (hãy nhập Biểu mẫu Phương pháp SOP trước)`
            );
          }
          const stepDisplayName = normStr(item.r.step_name || item.r["Tên bước hiển thị"] || item.r["Ghi chú bước"]) || null;
          steps.push({ method_id: found.id, name: stepDisplayName });
        }

        if (steps.length === 0) {
          throw new Error(`Quy trình "${wfName}" chưa có bước phương pháp hợp lệ`);
        }

        const existing = (
          await tx.query("SELECT id, version FROM oligo.ps_workflow WHERE lower(trim(name)) = lower(trim($1)) LIMIT 1", [
            wfName,
          ])
        ).rows[0];
        await saveWorkflow(tx, actor, existing?.id ?? null, {
          name: wfName,
          description,
          purifications,
          steps,
          status,
          ...(existing ? { version: existing.version, reason: `Nhập Excel (${fileName})` } : {}),
        });
        if (existing) updatedCount++;
        else createdCount++;
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (e: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        errors.push({ row_no: groupIdx, code: wfName, message: e?.message || String(e) });
      }
    }
  } else {
    throw new Error(`Biểu mẫu không hợp lệ: ${templateKey}`);
  }

  const logRow = (
    await tx.query(
      `INSERT INTO core.excel_import_log (
         template_key, template_name, target_dept_code, target_warehouse_code,
         file_name, total_rows, created_count, updated_count, error_count,
         errors_json, actor_id, actor_name
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12)
       RETURNING *`,
      [
        templateKey,
        templateName,
        targetDeptCode,
        targetWarehouseCode,
        fileName,
        rawRows.length,
        createdCount,
        updatedCount,
        errors.length,
        JSON.stringify(errors),
        actor.userId,
        actorDisplayName,
      ]
    )
  ).rows[0];

  await writeAudit(tx, actor, {
    entityType: "excel_import",
    entityId: logRow.id,
    action: "import",
    changes: {
      template: [null, templateKey],
      file_name: [null, fileName],
      created: [0, createdCount],
      updated: [0, updatedCount],
      errors: [0, errors.length],
    },
  });

  return {
    log: logRow,
    total_rows: rawRows.length,
    created_count: createdCount,
    updated_count: updatedCount,
    error_count: errors.length,
    errors,
  };
}

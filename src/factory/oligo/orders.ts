import { z } from "zod/v3";
import type { Tx } from "../core/db";
import { writeAudit } from "../core/audit";
import { authorize, hasFactoryPermission, registerPermissions, SYSTEM_ACTOR, type AuthzActor } from "../core/authz";
import { addDays, vnToday } from "../core/dates";
import { invalid, notFound } from "../core/errors";
import { nextNumber } from "../core/numbering";
import { parseInput } from "../core/records";
import { analyze, SequenceError } from "./analyzer";
import { loadCatalog } from "./catalog";
import { ensureLegacyOligoDataSeeded } from "./legacySync";
import { inferOligoFormat } from "../intake/kdEvents";
import {
  ensureOligoPricingSchema,
  linesTotal,
  loadPriceConfig,
  normalizeLegacySequence,
  orderSequenceLines,
  recomputeOrderTotalPrice,
  standardUnitPrice,
} from "./pricing";

registerPermissions([{ code: "oligo.order.manage", description: "Lập đơn Oligo, nhập / sửa / tách / gộp trình tự" }]);

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const PURIFICATIONS = ["DESALT", "OPC", "HPLC", "PAGE", "PCR_GEL", "PLASMID_DESALT"] as const;
export const FORMATS = ["LYOPHILIZED", "LIQUID"] as const;
export const OLIGO_ROLES = [
  "PRIMER",
  "PROBE",
  "POSITIVE_CONTROL",
  "TEMPLATE",
  "AMPLICON_LINEAR",
  "AMPLICON_PLASMID",
  "BLOCKER",
  "OTHER",
] as const;
export type OligoRole = (typeof OLIGO_ROLES)[number];

export function inferOligoRole(
  name: string,
  a: { product_type?: string },
  explicitRole?: string | null,
  explicitProductType?: string | null
): OligoRole {
  if (explicitRole) {
    const r = explicitRole.trim().toUpperCase();
    if ((OLIGO_ROLES as readonly string[]).includes(r)) {
      return r as OligoRole;
    }
    if (r === "AMPLICON_PLASMID" || r.includes("PLASMID") || r === "CIRCLEDNA") {
      return "AMPLICON_PLASMID";
    }
    if (
      r === "AMPLICON" ||
      r === "AMPLICON_LINEAR" ||
      r === "LINEARDNA" ||
      r === "PC" ||
      r.includes("AMPLICON") ||
      r.includes("CHUNG DUONG") ||
      r.includes("CHỨNG DƯƠNG")
    ) {
      return "AMPLICON_LINEAR";
    }
    if (r.includes("PROBE") || r.includes("DAU DO") || r.includes("ĐẦU DÒ")) {
      return "PROBE";
    }
  }
  const pt = (explicitProductType || a.product_type || "").toUpperCase();
  if (pt === "AMPLICON_PLASMID") {
    return "AMPLICON_PLASMID";
  }
  if (pt === "AMPLICON" || pt === "AMPLICON_LINEAR") {
    return "AMPLICON_LINEAR";
  }
  if (pt === "PROBE") {
    return "PROBE";
  }
  const n = (name || "").toUpperCase();
  if (n.includes("PLASMID")) {
    return "AMPLICON_PLASMID";
  }
  if (n.includes("AMPLICON") || n.endsWith("-PC") || n.endsWith("_PC")) {
    return "AMPLICON_LINEAR";
  }
  return "PRIMER";
}

async function oligoUnit(tx: Tx, orgUnitId: string) {
  const u = (await tx.query("SELECT id FROM core.org_unit WHERE id = $1 AND module_key = 'OLIGO' AND status = 'ACTIVE'", [orgUnitId])).rows[0];
  if (!u) throw invalid("Đơn Oligo phải thuộc một phòng có phân hệ Tổng hợp Oligo.");
}

const orderSchema = z.object({
  org_unit_id: z.string().uuid("chọn phòng Oligo"),
  internal_order_id: z.string().uuid().optional().nullable(),
  auto_internal_order: z.boolean().optional().default(true),
  customer_label: z.string().trim().max(200).optional().nullable(),
  due_date: z.string().regex(DATE, "ngày dạng YYYY-MM-DD").optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
});

export async function createOligoOrder(
  tx: Tx,
  actor: AuthzActor,
  input: unknown,
  options?: { trustedSystem?: boolean }
) {
  const data = parseInput(orderSchema, input);
  if (!(options?.trustedSystem && actor.isSystem)) {
    await authorize(tx, actor, "oligo.order.manage", data.org_unit_id);
  }
  await oligoUnit(tx, data.org_unit_id);
  let due = data.due_date ?? null;
  let hasConfirmedInitialDue = Boolean(due && !(options?.trustedSystem && actor.isSystem));
  let internalOrderId = data.internal_order_id ?? null;
  let customerLabel = data.customer_label?.trim() || null;
  let orderNotes = data.notes?.trim() || null;

  if (internalOrderId) {
    const io = (
      await tx.query(
        "SELECT id, code, org_unit_id, status, committed_date, requested_date, kd_po_code, notes, ship_to FROM intake.internal_order WHERE id = $1",
        [internalOrderId]
      )
    ).rows[0];
    if (!io || io.org_unit_id !== data.org_unit_id) throw invalid("Đơn nội bộ không thuộc phòng Oligo này.");
    if (!["RECEIVED", "ACCEPTED", "IN_PRODUCTION", "READY", "PARTIALLY_DELIVERED"].includes(io.status)) {
      throw invalid("Đơn nội bộ đã kết thúc.");
    }
    const ioDate = io.committed_date ? String(io.committed_date).slice(0, 10) : io.requested_date ? String(io.requested_date).slice(0, 10) : null;
    due ??= ioDate;
    if (io.committed_date) hasConfirmedInitialDue = true;
    const shipName = io.ship_to?.name ? String(io.ship_to.name).trim() : "";
    if (!customerLabel && shipName) {
      customerLabel = shipName;
    }
    orderNotes ??= io.notes || `Triển khai tổng hợp Oligo theo Đơn nội bộ ${io.code}`;
  } else if (data.auto_internal_order !== false) {
    // Tự động tạo và liên kết Đơn Nội Bộ tương ứng nếu người dùng tạo trực tiếp từ phân hệ Tổng hợp Oligo
    const creatorDept = (
      await tx.query(
        `SELECT COALESCE(ou_p.name, ou_r.name) AS name
           FROM core.user_profile up
           LEFT JOIN core.org_unit ou_p ON ou_p.id = up.org_unit_id
           LEFT JOIN core.user_role ur ON ur.user_id = up.user_id AND ur.revoked_at IS NULL
           LEFT JOIN core.org_unit ou_r ON ou_r.id = ur.scope_org_unit_id AND ou_r.unit_type = 'DEPARTMENT'
          WHERE up.user_id = $1
          LIMIT 1`,
        [actor.userId]
      )
    ).rows[0]?.name as string | undefined;
    const targetDeptName = (
      await tx.query("SELECT name FROM core.org_unit WHERE id = $1", [data.org_unit_id])
    ).rows[0]?.name as string | undefined;
    customerLabel ??= creatorDept || targetDeptName || "Phòng Tổng hợp Oligo";

    const ioCode = await nextNumber(tx, "INTERNAL_ORDER");
    const kdPoCode = await nextNumber(tx, "KD_PO_OLIGO");
    const autoDue = due && due >= vnToday() ? due : addDays(vnToday(), 7);
    due = autoDue;
    const newIo = (
      await tx.query(
        `INSERT INTO intake.internal_order
           (code, kd_po_id, kd_po_code, org_unit_id, ship_mode, ship_to, requested_date, committed_date, initial_committed_date, status, notes, created_by, updated_by)
         VALUES ($1, $2, $3, $4, 'TO_KD', $5, $6, $6, $6, 'IN_PRODUCTION', $7, $8, $8)
         RETURNING id, code, kd_po_code`,
        [
          ioCode,
          Math.floor(Date.now() / 1000) % 1000000,
          kdPoCode,
          data.org_unit_id,
          JSON.stringify({ name: customerLabel }),
          autoDue,
          orderNotes || `Đơn nội bộ đồng bộ từ ${customerLabel}`,
          actor.userId,
        ]
      )
    ).rows[0];
    const oligoItem = (
      await tx.query(
        "SELECT id, code, name, base_uom, kd_item_code FROM master.item WHERE code LIKE 'OLI-%' OR item_type = 'OLIGO_SERVICE' ORDER BY code LIMIT 1"
      )
    ).rows[0];
    await tx.query(
      `INSERT INTO intake.internal_order_line
         (order_id, line_no, kd_line_index, kd_item_code, kd_item_name, kd_unit, item_id, qty, transfer_price)
       VALUES ($1, 1, 0, $2, $3, $4, $5, 1, 850000)`,
      [
        newIo.id,
        oligoItem?.kd_item_code || oligoItem?.code || "OLI-CUSTOM-QPCR-SET",
        oligoItem?.name || customerLabel || "Bộ Primer/Probe & Amplicon theo yêu cầu",
        oligoItem?.base_uom || "Bộ",
        oligoItem?.id ?? null,
      ]
    );
    internalOrderId = newIo.id;
    hasConfirmedInitialDue = true;
    orderNotes ??= `Đơn nội bộ ${customerLabel}`;
  }

  if (due && due < vnToday()) throw invalid("Hạn giao không được trước hôm nay.");
  const initialDue = hasConfirmedInitialDue ? due : null;
  const code = await nextNumber(tx, "OLIGO_ORDER");
  const order = (
    await tx.query(
      `INSERT INTO oligo.oligo_order (code, org_unit_id, internal_order_id, customer_label, due_date, initial_due_date, notes, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING *`,
      [code, data.org_unit_id, internalOrderId, customerLabel, due, initialDue, orderNotes, actor.userId]
    )
  ).rows[0];
  await writeAudit(tx, actor, { entityType: "oligo_order", entityId: order.id, action: "create", changes: { code: [null, code], internal_order_id: [null, internalOrderId] } });
  return order;
}

const linesSchema = z.object({
  text: z.string().min(1, "dán ít nhất một trình tự").max(500_000),
  defaults: z.object({
    scale_code: z.string().min(1, "chọn thang tổng hợp mặc định"),
    purification: z.enum(PURIFICATIONS),
    format: z.enum(FORMATS),
    oligo_role: z.enum(OLIGO_ROLES).optional(),
    target_pathogen: z.string().trim().max(150).optional().nullable(),
  }),
});

interface ParsedLine {
  line: number;
  name: string;
  raw: string;
  scale_code: string;
  purification: string;
  format: string;
  oligo_role?: OligoRole;
  target_pathogen?: string | null;
}

/**
 * Parses "name; sequence; scale; purification; format" lines (tab or ';' separated, only the sequence is
 * required). Every line is checked first and nothing is saved if any line is wrong (all or nothing).
 */
async function parseLines(tx: Tx, text: string, defaults: z.infer<typeof linesSchema>["defaults"]) {
  const scales = new Map(
    (await tx.query("SELECT code, label FROM oligo.scale WHERE status = 'ACTIVE'")).rows.flatMap((s) => [
      [s.code.toUpperCase(), s.code],
      [s.label.toUpperCase().replace(/\s+/g, ""), s.code],
    ])
  );
  if (!scales.has(defaults.scale_code.toUpperCase())) throw invalid(`Thang tổng hợp "${defaults.scale_code}" không có trong cấu hình.`);
  const catalog = await loadCatalog(tx);
  const errors: { line: number; message: string }[] = [];
  const out: (ParsedLine & { a: ReturnType<typeof analyze> })[] = [];
  text.split(/\r?\n/).forEach((rawLine, i) => {
    const l = rawLine.trim();
    if (!l) return;
    const cols = l.split(/\t|;/).map((c) => c.trim());
    const [name, raw, scale, purification, format, roleCol, pathogenCol] = cols.length === 1 ? ["", cols[0]] : cols;
    const line = i + 1;
    const sc = scale ? scales.get(scale.toUpperCase().replace(/\s+/g, "")) : defaults.scale_code;
    if (!sc) return void errors.push({ line, message: `Thang "${scale}" không có trong cấu hình (thang ngoài bảng không tự đoán).` });
    const rawPu = (purification || defaults.purification).toUpperCase().trim();
    const pu =
      rawPu === "CARTRIDGE" || rawPu === "CARTRIGE" || rawPu === "OPC (CARTRIDGE)" || rawPu === "PUR-01"
        ? "OPC"
        : rawPu === "KHỬ MUỐI" || rawPu === "KHU MUOI" || rawPu === "LOẠI MUỐI" || rawPu === "LOAI MUOI" || rawPu === "DST"
        ? "DESALT"
        : rawPu === "KIT PCR/GEL" || rawPu === "KIT PCR / GEL" || rawPu === "PCR/GEL" || rawPu === "PCR_GEL"
        ? "PCR_GEL"
        : rawPu === "TÁCH CHIẾT PLASMID + KHỬ MUỐI" ||
          rawPu === "TACH CHIET PLASMID + KHU MUOI" ||
          rawPu === "PLASMID+DESALT" ||
          rawPu === "PLASMID_DESALT"
        ? "PLASMID_DESALT"
        : rawPu;
    if (!(PURIFICATIONS as readonly string[]).includes(pu)) {
      return void errors.push({
        line,
        message: `Tinh sạch "${purification}" không hợp lệ (DESALT, OPC, HPLC, PAGE, PCR_GEL, PLASMID_DESALT).`,
      });
    }
    const fo = (format || defaults.format).toUpperCase();
    const foNorm =
      fo === "DONG KHO" || fo === "ĐÔNG KHÔ"
        ? "LYOPHILIZED"
        : fo === "DUNG DICH" || fo === "DUNG DỊCH" || fo.startsWith("LIQUID")
        ? "LIQUID"
        : fo;
    if (!(FORMATS as readonly string[]).includes(foNorm)) return void errors.push({ line, message: `Định dạng "${format}" không hợp lệ (LYOPHILIZED / LIQUID).` });
    try {
      const cleanedRaw = normalizeLegacySequence(raw ?? "") || (raw ?? "");
      const a = analyze(cleanedRaw, catalog);
      const seqName = name || `Oligo ${line}`;
      const oligo_role = inferOligoRole(seqName, a, roleCol || defaults.oligo_role);
      const target_pathogen = (pathogenCol || defaults.target_pathogen || "").trim() || null;
      out.push({ line, name: seqName, raw: cleanedRaw, scale_code: sc, purification: pu, format: foNorm, oligo_role, target_pathogen, a });
    } catch (e) {
      if (e instanceof SequenceError) errors.push({ line, message: e.message });
      else throw e;
    }
  });
  if (errors.length) throw invalid(`Có ${errors.length} dòng lỗi, chưa lưu dòng nào.`, errors, "SEQUENCE_LINES_INVALID");
  if (!out.length) throw invalid("Không có trình tự nào.");
  if (out.length > 1000) throw invalid("Tối đa 1000 trình tự mỗi lần.");
  return out;
}

export function productTypeOf(
  a: ReturnType<typeof analyze>,
  role?: OligoRole | string | null,
  purification?: string | null
): string {
  const r = (role || "").toUpperCase();
  const pu = (purification || "").toUpperCase();
  if (r === "AMPLICON_PLASMID" || pu === "PLASMID_DESALT") return "AMPLICON_PLASMID";
  if (
    r === "AMPLICON_LINEAR" ||
    r === "TEMPLATE" ||
    r === "POSITIVE_CONTROL" ||
    pu === "PCR_GEL" ||
    a.product_type === "AMPLICON"
  ) {
    return "AMPLICON_LINEAR";
  }
  return a.product_type === "PROBE" ? "PROBE" : "PRIMER";
}

export async function insertSequence(
  tx: Tx,
  actor: AuthzActor,
  fields: {
    order_id: string | null;
    org_unit_id: string;
    line_no: number | null;
    name: string;
    raw: string;
    a: ReturnType<typeof analyze>;
    scale_code: string;
    purification: string;
    format: string;
    oligo_role?: OligoRole | string | null;
    target_pathogen?: string | null;
    parent_sequence_id?: string | null;
    relation?: string | null;
  }
) {
  await ensureOligoPricingSchema(tx);
  const code = await nextNumber(tx, "OLIGO_SEQUENCE");
  const a = fields.a;
  const role = inferOligoRole(fields.name, a, fields.oligo_role);
  const prodType = productTypeOf(a, role, fields.purification);
  const cfg = await loadPriceConfig(tx);
  let pricingType = "auto";
  let pricePct = 100;
  if (fields.order_id) {
    const ord = (await tx.query("SELECT pricing_type, price_percentage FROM oligo.oligo_order WHERE id = $1", [fields.order_id])).rows[0];
    if (ord) {
      pricingType = ord.pricing_type || "auto";
      pricePct = Number(ord.price_percentage ?? 100);
    }
  }
  const cls =
    prodType === "AMPLICON_PLASMID"
      ? "Amplicon (Plasmid)"
      : prodType === "AMPLICON_LINEAR"
      ? "Amplicon (Linear)"
      : "DNA";
  const priceLines = orderSequenceLines({
    sequenceStr: a.normalized || fields.raw,
    scale: fields.scale_code,
    purification: fields.purification,
    format: fields.format,
    classification: cls,
    pricingType,
    pricePercentage: pricePct,
    config: cfg,
    enforceLock: false,
  });
  const unitPrice = standardUnitPrice(priceLines);
  const seqPrice = linesTotal(priceLines);

  return (
    await tx.query(
      `INSERT INTO oligo.oligo_sequence (code, order_id, org_unit_id, line_no, name, raw_sequence, normalized_sequence, base_count, molecule_type, product_type,
         oligo_role, target_pathogen, scale_code, purification, format, mw, ext_coeff_260, tm, nmol_per_od, ug_per_od, gc_percent, modifications, warnings,
         parent_sequence_id, relation, unit_price, price, price_lines_json, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28::jsonb, $29, $29) RETURNING *`,
      [
        code, fields.order_id, fields.org_unit_id, fields.line_no, fields.name, fields.raw, a.normalized, a.length, a.molecule_type, prodType,
        role, fields.target_pathogen ?? null, fields.scale_code, fields.purification, fields.format, a.mw, a.ext_coeff_260, a.tm, a.nmol_per_od, a.ug_per_od, a.gc_percent, a.modifications,
        JSON.stringify(a.warnings), fields.parent_sequence_id ?? null, fields.relation ?? null, unitPrice, seqPrice, JSON.stringify(priceLines), actor.userId,
      ]
    )
  ).rows[0];
}

/** Adds pasted sequences to an order (all or nothing); properties are computed by the analyser. */
export async function addSequences(
  tx: Tx,
  actor: AuthzActor,
  orderId: string,
  input: unknown,
  options?: { trustedSystem?: boolean }
) {
  const data = parseInput(linesSchema, input);
  const order = (await tx.query("SELECT * FROM oligo.oligo_order WHERE id = $1 FOR UPDATE", [orderId])).rows[0];
  if (!order) throw notFound("đơn Oligo");
  if (!(options?.trustedSystem && actor.isSystem)) {
    await authorize(tx, actor, "oligo.order.manage", order.org_unit_id);
  }
  if (["COMPLETED", "DELIVERED", "CANCELLED"].includes(order.status)) throw invalid("Đơn đã kết thúc, không thêm trình tự.");
  const lines = await parseLines(tx, data.text, data.defaults);
  let lineNo = Number((await tx.query("SELECT coalesce(max(line_no), 0) AS n FROM oligo.oligo_sequence WHERE order_id = $1", [orderId])).rows[0].n);
  const created = [];
  for (const l of lines) {
    created.push(
      await insertSequence(tx, actor, {
        order_id: orderId,
        org_unit_id: order.org_unit_id,
        line_no: ++lineNo,
        name: l.name,
        raw: l.raw,
        a: l.a,
        scale_code: l.scale_code,
        purification: l.purification,
        format: l.format,
        oligo_role: l.oligo_role,
        target_pathogen: l.target_pathogen,
      })
    );
  }
  await recomputeOrderTotalPrice(tx, orderId);
  await writeAudit(tx, actor, { entityType: "oligo_order", entityId: orderId, action: "add_sequences", changes: { sequences: [null, created.length] } });
  return { added: created.length };
}

/** Order status is derived from its sequences (docs 02 §9.2), recomputed in the same transaction as any change. */
export async function recomputeOrderStatus(tx: Tx, actor: AuthzActor, orderId: string): Promise<void> {
  const order = (await tx.query("SELECT status FROM oligo.oligo_order WHERE id = $1 FOR UPDATE", [orderId])).rows[0];
  if (!order || order.status === "CANCELLED") return;
  const rows = (
    await tx.query(
      `SELECT CASE WHEN s.status = 'POOLED' THEN m.status ELSE s.status END AS st
         FROM oligo.oligo_sequence s
         LEFT JOIN oligo.oligo_pool p ON p.id = s.pool_id AND s.status = 'POOLED'
         LEFT JOIN oligo.oligo_sequence m ON m.id = p.master_sequence_id
        WHERE s.order_id = $1 AND s.status NOT IN ('CANCELLED', 'SPLIT')
          AND COALESCE(s.relation, '') <> 'FRAGMENT'
          AND NOT (s.status = 'FAILED' AND EXISTS (SELECT 1 FROM oligo.oligo_sequence r WHERE r.parent_sequence_id = s.id AND r.relation = 'RESYNTH'))`,
      [orderId]
    )
  ).rows.map((r) => r.st as string);
  let next = "PENDING";
  if (rows.length && rows.every((s) => s === "DELIVERED")) next = "DELIVERED";
  else if (rows.length && rows.every((s) => s === "COMPLETED" || s === "DELIVERED")) next = "COMPLETED";
  else if (rows.length && rows.every((s) => s === "FAILED")) next = "FAILED";
  else if (rows.some((s) => s !== "PENDING")) next = "IN_PROGRESS";
  if (next !== order.status) {
    await tx.query("UPDATE oligo.oligo_order SET status = $2, version = version + 1, updated_at = now() WHERE id = $1", [orderId, next]);
    await writeAudit(tx, actor, { entityType: "oligo_order", entityId: orderId, action: "derive_status", changes: { status: [order.status, next] } });
  }
}

/** Re-derives every order the given sequences serve, pool members of a pool master included. */
export async function recomputeOrdersOf(tx: Tx, actor: AuthzActor, sequenceIds: string[]): Promise<void> {
  const orders = (
    await tx.query(
      `SELECT DISTINCT s.order_id FROM oligo.oligo_sequence s WHERE s.id = ANY($1::uuid[]) AND s.order_id IS NOT NULL
       UNION
       SELECT DISTINCT m.order_id FROM oligo.oligo_pool p JOIN oligo.oligo_pool_member pm ON pm.pool_id = p.id JOIN oligo.oligo_sequence m ON m.id = pm.sequence_id
        WHERE p.master_sequence_id = ANY($1::uuid[])`,
      [sequenceIds]
    )
  ).rows;
  for (const o of orders) await recomputeOrderStatus(tx, actor, o.order_id);
}

/** Cancels an order whose sequences have not gone to synthesis yet. */
export async function cancelOligoOrder(tx: Tx, actor: AuthzActor, orderId: string, reason: unknown) {
  const why = parseInput(z.string().trim().min(3, "nhập lý do hủy"), reason);
  const order = (await tx.query("SELECT * FROM oligo.oligo_order WHERE id = $1 FOR UPDATE", [orderId])).rows[0];
  if (!order) throw notFound("đơn Oligo");
  await authorize(tx, actor, "oligo.order.manage", order.org_unit_id);
  const started = await tx.query("SELECT 1 FROM oligo.oligo_sequence WHERE order_id = $1 AND status NOT IN ('PENDING', 'SPLIT', 'CANCELLED') LIMIT 1", [orderId]);
  if (started.rowCount) throw invalid("Đơn đã có trình tự được gộp hoặc xếp mẻ, không hủy được. Hủy gộp / hủy mẻ trước.");
  await tx.query("UPDATE oligo.oligo_sequence SET status = 'CANCELLED', version = version + 1, updated_at = now(), updated_by = $2 WHERE order_id = $1 AND status <> 'CANCELLED'", [orderId, actor.userId]);
  await tx.query("UPDATE oligo.oligo_order SET status = 'CANCELLED', version = version + 1, updated_at = now(), updated_by = $2 WHERE id = $1", [orderId, actor.userId]);
  await writeAudit(tx, actor, { entityType: "oligo_order", entityId: orderId, action: "cancel", changes: { status: [order.status, "CANCELLED"] }, reason: why });
}

/** Org units of Oligo orders the actor may see. */
export async function visibleOligoUnits(tx: Tx, actor: AuthzActor): Promise<string[] | "ALL"> {
  if (await hasFactoryPermission(tx, actor, "oligo.view")) return "ALL";
  const units = (await tx.query("SELECT id FROM core.org_unit WHERE module_key = 'OLIGO'")).rows.map((r) => r.id as string);
  const out: string[] = [];
  for (const u of units) if (await hasFactoryPermission(tx, actor, "oligo.view", u)) out.push(u);
  return out;
}

async function hasExplicitHumanDateCommitment(
  tx: Tx,
  order: { id: string; due_date?: unknown; initial_due_date?: unknown; due_date_change_count?: unknown; created_by?: unknown },
  linkedIo?: { id: string; committed_date?: unknown; due_date_change_count?: unknown } | null
): Promise<boolean> {
  if (Number(order.due_date_change_count || 0) > 0) return true;
  if (linkedIo && Number(linkedIo.due_date_change_count || 0) > 0) return true;
  if (linkedIo && !linkedIo.committed_date) return false;

  // Nếu đơn Oligo được tạo thủ công trực tiếp bởi nhân viên (không gắn PO KD hoặc đã có initial_due_date khi tạo thủ công)
  if (!linkedIo) {
    return Boolean(order.initial_due_date);
  }

  const oligoDateAudit = await tx.query(
    `SELECT 1
       FROM core.audit_log al
      WHERE al.entity_type = 'oligo_order'
        AND al.entity_id::text = $1::text
        AND COALESCE(al.user_id, 0) > 0
        AND (
          al.action = 'change_due_date'
          OR (
            al.action = 'update_meta'
            AND al.changes ? 'due_date'
            AND (al.changes->'due_date'->>1) IS NOT NULL
          )
        )
      LIMIT 1`,
    [order.id]
  );
  if (oligoDateAudit.rowCount) return true;

  const ioDateAudit = await tx.query(
    `SELECT 1
       FROM core.audit_log al
      WHERE al.entity_type = 'internal_order'
        AND al.entity_id::text = $1::text
        AND COALESCE(al.user_id, 0) > 0
        AND al.action IN ('accept', 'change_date')
      LIMIT 1`,
    [linkedIo.id]
  );
  if (ioDateAudit.rowCount) {
    const oDue = order.due_date ? String(order.due_date).slice(0, 10) : "";
    const ioComm = linkedIo.committed_date ? String(linkedIo.committed_date).slice(0, 10) : "";
    return Boolean(oDue && ioComm && oDue === ioComm);
  }
  return false;
}

async function syncPendingOligoDueDatesFromInternalOrders(tx: Tx): Promise<void> {
  await tx.query(
    `UPDATE oligo.oligo_order oo
        SET due_date = io.committed_date,
            initial_due_date = COALESCE(io.initial_committed_date, io.committed_date),
            updated_at = now()
       FROM intake.internal_order io
      WHERE oo.internal_order_id = io.id
        AND io.committed_date IS NOT NULL
        AND oo.due_date_change_count = 0
        AND COALESCE(io.due_date_change_count, 0) = 0
        AND oo.due_date IS DISTINCT FROM io.committed_date
        AND NOT EXISTS (
          SELECT 1
            FROM core.audit_log al
           WHERE al.entity_type = 'oligo_order'
             AND al.entity_id::text = oo.id::text
             AND COALESCE(al.user_id, 0) > 0
             AND (
               al.action = 'change_due_date'
               OR (al.action = 'update_meta' AND al.changes ? 'due_date' AND (al.changes->'due_date'->>1) IS NOT NULL)
             )
        )`
  );
}

export async function updateOligoOrderMeta(tx: Tx, actor: AuthzActor, orderId: string, input: unknown) {
  const schema = z.object({
    notes: z.string().trim().max(2000).optional().nullable(),
    customer_label: z.string().trim().max(200).optional().nullable(),
    due_date: z.string().regex(DATE, "Ngày giao dạng YYYY-MM-DD").optional().nullable(),
    date_change_reason: z.string().trim().optional().nullable(),
    internal_order_id: z.string().uuid().optional().nullable(),
  });
  const data = parseInput(schema, input);
  const order = (await tx.query("SELECT * FROM oligo.oligo_order WHERE id = $1 FOR UPDATE", [orderId])).rows[0];
  if (!order) throw notFound("đơn Oligo");
  await authorize(tx, actor, "oligo.order.manage", order.org_unit_id);

  const nextIoId = data.internal_order_id !== undefined ? data.internal_order_id || null : order.internal_order_id;
  const linkedIo = nextIoId
    ? (await tx.query("SELECT id, org_unit_id, status, committed_date, due_date_change_count FROM intake.internal_order WHERE id = $1", [nextIoId])).rows[0]
    : null;
  if (data.internal_order_id && (!linkedIo || linkedIo.org_unit_id !== order.org_unit_id)) {
    throw invalid("Đơn nội bộ không thuộc Phòng Tổng hợp Oligo này.");
  }
  const alreadyCommittedByHuman = data.due_date
    ? await hasExplicitHumanDateCommitment(tx, order, linkedIo)
    : true;
  const isInitialCommitment = Boolean(data.due_date && (!alreadyCommittedByHuman || (linkedIo && !linkedIo.committed_date)));

  const oldDue = order.due_date ? String(order.due_date).slice(0, 10) : null;
  const newDue = data.due_date !== undefined ? data.due_date : oldDue;
  const isDateChanged = Boolean(newDue && newDue !== oldDue && !isInitialCommitment);

  if (isDateChanged) {
    if (!data.date_change_reason || data.date_change_reason.trim().length < 3) {
      throw invalid("Vui lòng nhập lý do thay đổi ngày giao hàng (tối thiểu 3 ký tự).");
    }
  }

  const nextNotes = data.notes !== undefined ? data.notes || null : order.notes;
  const nextLabel = data.customer_label !== undefined ? data.customer_label || null : order.customer_label;

  const upd = (
    await tx.query(
      `UPDATE oligo.oligo_order
          SET notes = $2,
              customer_label = $3,
              due_date = $4,
              initial_due_date = CASE WHEN $8::boolean THEN $4 ELSE initial_due_date END,
              due_date_change_count = CASE WHEN $5::boolean THEN due_date_change_count + 1 ELSE due_date_change_count END,
              internal_order_id = $6,
              version = version + 1,
              updated_at = now(),
              updated_by = $7
        WHERE id = $1
        RETURNING *`,
      [orderId, nextNotes, nextLabel, newDue, isDateChanged, nextIoId, actor.userId, isInitialCommitment]
    )
  ).rows[0];

  // Đồng bộ 2 chiều sang Đơn Nội Bộ liên kết
  if (nextIoId) {
    if (isInitialCommitment && newDue) {
      await tx.query(
        `UPDATE intake.internal_order
            SET committed_date = $2,
                initial_committed_date = COALESCE(initial_committed_date, $2),
                status = CASE WHEN status = 'RECEIVED' THEN 'ACCEPTED' ELSE status END,
                notes = COALESCE($3, notes),
                version = version + 1,
                updated_at = now(),
                updated_by = $4
          WHERE id = $1`,
        [nextIoId, newDue, nextNotes, actor.userId]
      );
    } else if (isDateChanged && newDue) {
      await tx.query(
        `UPDATE intake.internal_order
            SET committed_date = $2,
                due_date_change_count = due_date_change_count + 1,
                notes = COALESCE($3, notes),
                version = version + 1,
                updated_at = now(),
                updated_by = $4
          WHERE id = $1`,
        [nextIoId, newDue, nextNotes, actor.userId]
      );
    } else if (data.notes !== undefined) {
      await tx.query(
        `UPDATE intake.internal_order
            SET notes = $2, updated_at = now(), updated_by = $3
          WHERE id = $1`,
        [nextIoId, nextNotes, actor.userId]
      );
    }
  }

  await writeAudit(tx, actor, {
    entityType: "oligo_order",
    entityId: orderId,
    action: isDateChanged ? "change_due_date" : "update_meta",
    changes: {
      due_date: [oldDue, newDue],
      notes: [order.notes, nextNotes],
      internal_order_id: [order.internal_order_id, nextIoId],
    },
    reason: data.date_change_reason || undefined,
  });

  return upd;
}

export async function listOligoOrders(tx: Tx, actor: AuthzActor, status?: string) {
  await ensureLegacyOligoDataSeeded(tx);
  await ensureOligoPricingSchema(tx);
  await syncPendingOligoDueDatesFromInternalOrders(tx);
  const units = await visibleOligoUnits(tx, actor);
  if (units !== "ALL" && !units.length) return [];
  return (
    await tx.query(
      `SELECT o.id, o.code, o.customer_label, o.due_date, o.initial_due_date, o.due_date_change_count, o.notes, o.status, o.created_at,
              o.pricing_type, o.price_percentage::float AS price_percentage, o.vat_rate::float AS vat_rate, o.total_price::float AS total_price,
              o.internal_order_id, io.code AS internal_order_code, io.kd_po_code, io.requested_date, io.committed_date, io.notes AS internal_order_notes,
              (SELECT count(*)::int FROM oligo.oligo_sequence s WHERE s.order_id = o.id AND s.status NOT IN ('CANCELLED', 'SPLIT') AND COALESCE(s.relation, '') <> 'FRAGMENT') AS sequence_count,
              (SELECT count(*)::int FROM oligo.oligo_sequence s WHERE s.order_id = o.id AND s.status NOT IN ('CANCELLED', 'SPLIT') AND COALESCE(s.relation, '') <> 'FRAGMENT' AND s.product_type IN ('PRIMER', 'PROBE')) AS primer_probe_count,
              (SELECT count(*)::int FROM oligo.oligo_sequence s WHERE s.order_id = o.id AND s.status NOT IN ('CANCELLED', 'SPLIT') AND COALESCE(s.relation, '') <> 'FRAGMENT' AND s.product_type IN ('AMPLICON_LINEAR', 'AMPLICON_PLASMID')) AS amplicon_count,
              (SELECT count(*)::int FROM oligo.oligo_sequence s WHERE s.order_id = o.id AND s.status = 'COMPLETED' AND COALESCE(s.relation, '') <> 'FRAGMENT') AS ready_count,
              (SELECT count(*)::int FROM oligo.oligo_sequence s WHERE s.order_id = o.id AND s.status = 'DELIVERED' AND COALESCE(s.relation, '') <> 'FRAGMENT') AS delivered_count,
              (SELECT string_agg(
                 coalesce(s.code, '') || ' ' || coalesce(s.name, '') || ' ' || coalesce(s.raw_sequence, '') || ' ' || coalesce(s.scale_code, '') || ' ' || coalesce(s.purification, ''),
                 ' · '
               )
                 FROM oligo.oligo_sequence s
                WHERE s.order_id = o.id AND s.status NOT IN ('CANCELLED', 'SPLIT') AND COALESCE(s.relation, '') <> 'FRAGMENT') AS sequence_search_text,
              (SELECT coalesce(array_agg(DISTINCT s.purification), '{}'::text[])
                 FROM oligo.oligo_sequence s
                WHERE s.order_id = o.id AND s.status NOT IN ('CANCELLED', 'SPLIT') AND COALESCE(s.relation, '') <> 'FRAGMENT') AS purifications,
              (SELECT coalesce(array_agg(DISTINCT s.scale_code), '{}'::text[])
                 FROM oligo.oligo_sequence s
                WHERE s.order_id = o.id AND s.status NOT IN ('CANCELLED', 'SPLIT') AND COALESCE(s.relation, '') <> 'FRAGMENT') AS scales
         FROM oligo.oligo_order o LEFT JOIN intake.internal_order io ON io.id = o.internal_order_id
        WHERE ($1::uuid[] IS NULL OR o.org_unit_id = ANY($1::uuid[])) AND ($2::text IS NULL OR o.status = $2)
        ORDER BY o.created_at DESC LIMIT 300`,
      [units === "ALL" ? null : units, status ?? null]
    )
  ).rows;
}

const GENERIC_SEQ_NAME_RE = /^(standard\s+primer|custom\s+primer|probe|oligo\s+\d+|pri-\d|prb-\d|oli-)/i;
const MOD_TOKEN_CHECK_RE = /^(FAM|HEX|TET|JOE|VIC|ROX|TXR|TAMRA|CY3|CY5|CY5\.5|CY7|AF\d+|BHQ[0-3]?|MGB|BIOTIN|NH2|5'|3')$/i;
const SCALE_TOKEN_CHECK_RE = /^(\d+\s*(?:nmol|umol|µmol|od|base|bp|nt)|desalt|opc|hplc|page|liquid|lyophilized|đông\s*khô|dung\s*dịch)$/i;

function extractLabelAndSeqFromIoLine(specRaw: unknown, notesRaw: unknown, nameRaw: unknown): { label: string; normSeq: string } {
  const combined = [String(specRaw || ""), String(notesRaw || ""), String(nameRaw || "")].filter(Boolean).join(" | ");
  const okLabel = (s: string) => {
    const c = s.trim();
    return Boolean(c) && c.length <= 60 && !MOD_TOKEN_CHECK_RE.test(c) && !SCALE_TOKEN_CHECK_RE.test(c);
  };
  let label = "";
  const m1 = combined.match(/Trình\s*tự\s*:\s*\(([^()]{1,60})\)\s*[-–—:]\s*([^\s|;,\r\n)]+)/i);
  const mBracket5 = combined.match(/\[([^\[\]]{1,60})\]\s*[-–—:]?\s*(5['’`´]-?[^\s|;,\r\n)]+)/i);
  if (m1 && okLabel(m1[1])) label = m1[1].trim();
  if (!label && mBracket5 && okLabel(mBracket5[1])) label = mBracket5[1].trim();
  if (!label) {
    const m2 = combined.match(/^\[([^\[\]]{1,60})\]|trình\s*tự\s*\[([^\[\]]{1,60})\]|\(\s*\[([^\[\]]{1,60})\]/i);
    const v = (m2?.[1] || m2?.[2] || m2?.[3] || "").trim();
    if (v && okLabel(v)) label = v;
  }
  if (!label) {
    const m3 = combined.match(/\(([^()]{1,60})\)\s*[-–—:]\s*([A-Za-z0-9[\]/+]{6,})/);
    if (m3 && okLabel(m3[1])) label = m3[1].trim();
  }
  if (!label) {
    const m4 = combined.match(/(?:^|[|;\s])(?:tên(?:\s*trình\s*tự)?|name)\s*[:=]\s*([^|;\r\n()]{1,60})/i);
    if (m4 && okLabel(m4[1])) label = m4[1].trim();
  }
  if (!label && notesRaw) {
    const cleanedNote = String(notesRaw)
      .replace(/\[Phân phối hãng[^\]]*\]/gi, "")
      .replace(/Trình\s*tự\s*:\s*[^|\r\n;]+/gi, "")
      .trim();
    for (const seg of cleanedNote.split(/[|\r\n;]+/).map((x) => x.trim()).filter(Boolean)) {
      const strippedSeq = seg.replace(/\[[^\]]+\]|\/[^/]+\/|5['’`´]?|3['’`´]?|[-+\s()]/g, "");
      if (/^[ACGTUIRYSWKMBDHVN]{8,}$/i.test(strippedSeq)) continue;
      if (okLabel(seg)) {
        label = seg;
        break;
      }
    }
  }

  let normSeq = "";
  const fivePrimeMatches = Array.from(combined.matchAll(/5['’`´]-[A-Za-z0-9[\]/+-]{6,}?(?:-3['’`´])?(?=[\s|;,\r\n)]|$)/gi)).map((m) =>
    m[0].trim()
  );
  const seqCandidates = [
    ...(m1?.[2] ? [m1[2].trim()] : []),
    ...(mBracket5?.[2] ? [mBracket5[2].trim()] : []),
    ...Array.from(combined.matchAll(/Trình\s*tự\s*:\s*([^|\r\n;]+)/gi)).map((m) => m[1].trim()),
    ...fivePrimeMatches,
  ];
  for (const rawC of seqCandidates) {
    const c = rawC
      .replace(/^\([^()]{1,60}\)\s*[-–—:]\s*/, "")
      .replace(/^\[[^\[\]]{1,60}\]\s*[-–—:]\s*/, "")
      .replace(/\)+$/g, "")
      .replace(/\s+/g, "");
    const stripped = c.replace(/\[[^\]]+\]|\/[^/]+\/|5['’`´]?|3['’`´]?|[-+()]/g, "");
    if (/^[ACGTUIRYSWKMBDHVN]{6,}$/i.test(stripped)) {
      normSeq = stripped.toUpperCase();
      break;
    }
  }
  return { label, normSeq };
}

export async function getOligoOrder(tx: Tx, actor: AuthzActor, id: string) {
  await ensureLegacyOligoDataSeeded(tx);
  await ensureOligoPricingSchema(tx);
  await syncPendingOligoDueDatesFromInternalOrders(tx);
  const order = (
    await tx.query(
      `SELECT o.*, o.price_percentage::float AS price_percentage, o.vat_rate::float AS vat_rate, o.total_price::float AS total_price,
              io.code AS internal_order_code, io.kd_po_code, io.kd_so_code, io.requested_date, io.committed_date,
              io.due_date_change_count AS io_due_date_change_count, io.notes AS internal_order_notes
         FROM oligo.oligo_order o
         LEFT JOIN intake.internal_order io ON io.id = o.internal_order_id
        WHERE o.id = $1`,
      [id]
    )
  ).rows[0];
  if (!order) throw notFound("đơn Oligo");
  const units = await visibleOligoUnits(tx, actor);
  if (units !== "ALL" && !units.includes(order.org_unit_id)) throw notFound("đơn Oligo");
  const isInitialDateCommitment = !(await hasExplicitHumanDateCommitment(
    tx,
    order,
    order.internal_order_id
      ? {
          id: order.internal_order_id,
          committed_date: order.committed_date,
          due_date_change_count: order.io_due_date_change_count,
        }
      : null
  ));
  const sequences = (
    await tx.query(
      `SELECT s.id, s.code, s.line_no, s.name, s.raw_sequence, s.normalized_sequence, s.base_count, s.molecule_type, s.product_type,
              s.oligo_role, s.target_pathogen, s.scale_code, s.purification,
              s.format, s.mw::float AS mw, s.ext_coeff_260::float AS ext_coeff_260, s.tm::float AS tm, s.nmol_per_od::float AS nmol_per_od, s.ug_per_od::float AS ug_per_od,
              s.gc_percent::float AS gc_percent, s.modifications, s.warnings, s.status, s.parent_sequence_id, s.relation, s.pool_id, s.version,
              s.unit_price::float AS unit_price, s.price::float AS price, s.price_lines_json,
              m.code AS pool_master_code
         FROM oligo.oligo_sequence s
         LEFT JOIN oligo.oligo_pool p ON p.id = s.pool_id LEFT JOIN oligo.oligo_sequence m ON m.id = p.master_sequence_id
        WHERE s.order_id = $1 ORDER BY s.line_no NULLS LAST, s.code`,
      [id]
    )
  ).rows;

  // Liên kết ngược dòng Đơn nội bộ / PO (Mã VT + Số lượng ống đặt) và bổ sung tên trình tự bị thiếu
  if (order.internal_order_id && sequences.length > 0) {
    try {
      const ioLines = (
        await tx.query(
          `SELECT l.line_no, l.kd_item_code, l.kd_item_name, l.kd_unit, l.qty::float AS qty,
                  l.specification, l.line_notes, i.code AS item_code, i.name AS item_name, i.base_uom
             FROM intake.internal_order_line l
             LEFT JOIN master.item i ON i.id = l.item_id
            WHERE l.order_id = $1
            ORDER BY l.line_no ASC`,
          [order.internal_order_id]
        )
      ).rows;

      const labelBySeq = new Map<string, string>();
      const ioLineBySeq = new Map<string, any>();
      const ioLineByLineNo = new Map<number, any>();
      const ioLineByNameNorm = new Map<string, any>();
      const ioLinesParsed: Array<{ ln: any; labelLower: string; normSeq: string; sku: string }> = [];
      let sharedUnlabeledPre01Qty = 0;
      for (const ln of ioLines) {
        if (ln.line_no != null) ioLineByLineNo.set(Number(ln.line_no), ln);
        const sku = String(ln.kd_item_code || ln.item_code || "").trim();
        const parsed = extractLabelAndSeqFromIoLine(ln.specification, ln.line_notes, ln.kd_item_name);
        ioLinesParsed.push({
          ln,
          labelLower: String(parsed.label || "").trim().toLowerCase(),
          normSeq: parsed.normSeq,
          sku,
        });
        if (!parsed.label && !parsed.normSeq && /^PRE-01$/i.test(sku)) {
          sharedUnlabeledPre01Qty += Math.max(1, Number(ln.qty) || 1);
        }
        if (parsed.label && parsed.normSeq && !labelBySeq.has(parsed.normSeq)) {
          labelBySeq.set(parsed.normSeq, parsed.label);
        }
        if (parsed.normSeq && !ioLineBySeq.has(parsed.normSeq)) {
          ioLineBySeq.set(parsed.normSeq, ln);
        }
        for (const nm of [parsed.label, ln.kd_item_name, ln.item_name]) {
          const norm = String(nm || "").trim().toLowerCase();
          if (norm && !ioLineByNameNorm.has(norm)) ioLineByNameNorm.set(norm, ln);
        }
      }

      // Nếu dòng nội bộ chưa có line_notes (đơn cũ đồng bộ trước khi bổ sung), đối chiếu ngược ghi chú từng trình tự từ sales_orders
      const soNoteBySeq = new Map<string, string>();
      const soLabelBySeq = new Map<string, string>();
      if (ioLines.some((ln: any) => !String(ln.line_notes || "").trim()) && (order.kd_po_code || order.kd_so_code)) {
        const hasSalesOrdersTable = Boolean(
          (await tx.query(`SELECT to_regclass('public.sales_orders') AS reg`)).rows[0]?.reg
        );
        const soRows = hasSalesOrdersTable
          ? (
              await tx.query(
                `SELECT items FROM sales_orders
                  WHERE ($1::text IS NOT NULL AND procure_order_code = $1)
                     OR ($2::text IS NOT NULL AND order_code = $2)
                  ORDER BY id ASC`,
                [order.kd_po_code || null, order.kd_so_code || null]
              )
            ).rows
          : [];
        for (const sr of soRows) {
          let sItems: any[] = sr.items;
          if (typeof sItems === "string") {
            try { sItems = JSON.parse(sItems); } catch { sItems = []; }
          }
          if (!Array.isArray(sItems)) continue;
          for (const si of sItems) {
            const rawSeqStr = String(si?.sequence || si?.oligo_sequence || "").trim();
            const seqKey = rawSeqStr.replace(/\[[^\]]+\]|\/[^/]+\/|5['’`´]?|3['’`´]?|[-+\s()]/g, "").toUpperCase();
            if (seqKey.length < 6) continue;
            const n = String(si?.notes || si?.note || "").trim();
            const lbl = String(si?.oligoSeqLabel || si?.oligo_seq_label || si?.sequence_name || "").trim();
            if (n && !soNoteBySeq.has(seqKey)) soNoteBySeq.set(seqKey, n);
            if (lbl && !soLabelBySeq.has(seqKey)) soLabelBySeq.set(seqKey, lbl);
          }
        }
      }

      const normSeqOf = (s: any) =>
        String(s.normalized_sequence || s.raw_sequence || "")
          .replace(/\[[^\]]+\]|\/[^/]+\/|5['’`´]?|3['’`´]?|[-+\s()]/g, "")
          .toUpperCase();

      const nonFragmentSeqCount = sequences.filter((x: any) => x.relation !== "FRAGMENT" && x.status !== "CANCELLED").length;
      const hasSharedPoLyo =
        sharedUnlabeledPre01Qty > 0 && (nonFragmentSeqCount <= 1 || sharedUnlabeledPre01Qty >= nonFragmentSeqCount);
      const seqIdTexts = sequences.map((x: any) => String(x.id)).filter(Boolean);
      const manuallyEditedFormatIds = new Set<string>(
        seqIdTexts.length > 0
          ? (
              await tx.query(
                `SELECT DISTINCT al.entity_id::text AS id
                   FROM core.audit_log al
                  WHERE al.entity_type = 'oligo_sequence'
                    AND al.entity_id::text = ANY($1::text[])
                    AND COALESCE(al.user_id, 0) > 0
                    AND (
                      al.action = 'edit_format'
                      OR (al.action = 'edit' AND al.changes ? 'format')
                    )`,
                [seqIdTexts]
              )
            ).rows.map((r: any) => String(r.id))
          : []
      );
      let lazyPriceCfg: Awaited<ReturnType<typeof loadPriceConfig>> | null = null;
      let anyFormatHealed = false;

      for (const s of sequences) {
        const seqKey = normSeqOf(s);
        const curNameStr = String(s.name || "").trim();
        if (GENERIC_SEQ_NAME_RE.test(curNameStr) || /Trình\s*tự\s*:/i.test(curNameStr)) {
          const matchedLabel =
            labelBySeq.get(seqKey) ||
            soLabelBySeq.get(seqKey) ||
            extractLabelAndSeqFromIoLine("", soNoteBySeq.get(seqKey) || "", "").label;
          if (matchedLabel && matchedLabel !== s.name) {
            await tx.query("UPDATE oligo.oligo_sequence SET name = $2, updated_at = now() WHERE id = $1", [s.id, matchedLabel]);
            s.name = matchedLabel;
          }
        }

        if (s.relation === "FRAGMENT") continue;
        const seqNameLower = String(s.name || "").trim().toLowerCase();
        let matchedLine = ioLineBySeq.get(seqKey) ?? (seqNameLower ? ioLineByNameNorm.get(seqNameLower) : undefined);
        if (!matchedLine && seqNameLower) {
          matchedLine = ioLines.find((ln: any) => {
            const hay = `${ln.kd_item_name || ""} ${ln.item_name || ""}`.toLowerCase();
            return hay.includes(seqNameLower);
          });
        }
        if (!matchedLine && s.relation !== "SPLIT" && s.relation !== "RESYNTH" && s.line_no != null) {
          matchedLine = ioLineByLineNo.get(Number(s.line_no));
        }

        const resolvedNote =
          String(matchedLine?.line_notes || "").trim() ||
          soNoteBySeq.get(seqKey) ||
          null;
        if (resolvedNote) {
          s.line_notes = resolvedNote;
        }
        if (matchedLine) {
          s.source_item_code = matchedLine.kd_item_code || matchedLine.item_code || null;
          const rawQty = Number(matchedLine.qty) > 0 ? Number(matchedLine.qty) : 1;
          const rawUnit = String(matchedLine.kd_unit || matchedLine.base_uom || "").trim();
          const isBaseUnit = /^(base|bp|nt|nucleotide)s?$/i.test(rawUnit);
          const baseCount = Number(s.base_count) > 0 ? Number(s.base_count) : 0;
          const tubeCount =
            s.relation === "SPLIT"
              ? 1
              : isBaseUnit
                ? (baseCount > 0 ? Math.max(1, Math.round(rawQty / baseCount)) : 1)
                : Math.max(1, Math.round(rawQty));
          s.requested_qty = tubeCount;
          s.requested_unit = "ống";
        }

        // Đối chiếu định dạng (Đông khô / Dung dịch) với các dòng SKU trên PO Kinh doanh:
        // - Tự động sửa ngay nếu trình tự chưa vào bước Hậu tổng hợp (PENDING / QUEUED / SYNTHESIZING / SYNTHESIZED)
        //   mà trước đây bị đồng bộ nhầm thành LYOPHILIZED dù PO không đặt PRE-01.
        // - Nếu đã qua Hậu tổng hợp / Đã giao (VD: OL2612-0006), đính kèm `po_expected_format` để giao diện cảnh báo & cho phép đồng bộ 1-click.
        if (order.kd_po_code && ioLinesParsed.length > 0 && s.status !== "CANCELLED") {
          const relatedEntries = ioLinesParsed.filter((entry) => {
            if (matchedLine && entry.ln === matchedLine) return true;
            if (seqKey.length >= 6 && entry.normSeq && entry.normSeq === seqKey) return true;
            if (seqNameLower && entry.labelLower && entry.labelLower === seqNameLower) return true;
            if (seqNameLower.length >= 2) {
              const hay = `${entry.ln.kd_item_name || ""} ${entry.ln.specification || ""} ${entry.ln.line_notes || ""}`.toLowerCase();
              if (hay.includes(`[${seqNameLower}]`)) return true;
            }
            return false;
          });
          if (relatedEntries.length > 0 || s.purification === "HPLC" || Boolean(resolvedNote)) {
            const relSkus = relatedEntries.map((e) => e.sku).filter(Boolean);
            const relText = [
              ...relatedEntries.flatMap((e) => [e.ln.kd_item_name, e.ln.specification, e.ln.line_notes]),
              resolvedNote || "",
              soNoteBySeq.get(seqKey) || "",
            ]
              .filter(Boolean)
              .join(" | ");
            const expectedFmt = inferOligoFormat(
              relSkus,
              relText,
              s.raw_sequence || s.normalized_sequence,
              hasSharedPoLyo,
              s.purification
            );
            s.po_expected_format = expectedFmt;

            const prePostStatuses = ["PENDING", "QUEUED", "SYNTHESIZING", "SYNTHESIZED"];
            if (
              !manuallyEditedFormatIds.has(String(s.id)) &&
              s.format !== expectedFmt &&
              prePostStatuses.includes(String(s.status || ""))
            ) {
              if (!lazyPriceCfg) lazyPriceCfg = await loadPriceConfig(tx);
              const cls =
                s.product_type === "AMPLICON_PLASMID"
                  ? "Amplicon (Plasmid)"
                  : s.product_type === "AMPLICON_LINEAR"
                    ? "Amplicon (Linear)"
                    : "DNA";
              const pLines = orderSequenceLines({
                sequenceStr: s.normalized_sequence || s.raw_sequence,
                scale: s.scale_code,
                purification: s.purification,
                format: expectedFmt,
                classification: cls,
                config: lazyPriceCfg,
                enforceLock: false,
              });
              const newTotal = linesTotal(pLines);
              const newUnit = standardUnitPrice(pLines);
              await tx.query(
                `UPDATE oligo.oligo_sequence
                    SET format = $2, unit_price = $3, price = $4, price_lines_json = $5::jsonb, updated_at = now()
                  WHERE id = $1`,
                [s.id, expectedFmt, newUnit, newTotal, JSON.stringify(pLines)]
              );
              s.format = expectedFmt;
              s.unit_price = newUnit;
              s.price = newTotal;
              s.price_lines_json = pLines;
              anyFormatHealed = true;
            }
          }
        }
      }
      if (anyFormatHealed) {
        await recomputeOrderTotalPrice(tx, order.id);
      }
    } catch {
      // Không làm lỗi thao tác xem đơn nếu đối chiếu dòng PO thất bại
    }
  }

  return { ...order, is_initial_date_commitment: isInitialDateCommitment, sequences };
}

import { z } from "zod/v3";
import { withTransaction, type Tx } from "../core/db";
import { writeAudit } from "../core/audit";
import { SYSTEM_ACTOR } from "../core/authz";
import { addDays, vnToday } from "../core/dates";
import { notifyUsers, usersWithPermission } from "../core/notifications";
import { nextNumber } from "../core/numbering";
import { enqueueEvent } from "../core/outbox";
import { runTransition } from "../core/stateMachine";
import type { BridgeEvent } from "./gateway";
import { notifyNewOrder, orderMachine } from "./orders";
import { syncOrderStatus } from "./shipments";
import { ensureDeviceModelForPoLine } from "./orderDispatchOps";
import { addSequences, createOligoOrder } from "../oligo/orders";
import { kitSpecOf, kitSpecToFactorySupplyAndTube } from "@/frontend/utils/packagingForm";

let internalOrderLineColumnsEnsured = false;
export async function ensureInternalOrderLineKitSpecColumns(_tx: Tx) {
  internalOrderLineColumnsEnsured = true;
}

const FACTORY_UNITS = ["KIT", "OLIGO", "DEVICE"] as const;

const DEPARTMENT_DEFAULTS: Record<(typeof FACTORY_UNITS)[number], { code: string; name: string }> = {
  OLIGO: { code: "P-OLIGO", name: "Phòng Tổng hợp Oligo" },
  KIT: { code: "P-KIT", name: "Phòng Sản xuất Kit" },
  DEVICE: { code: "P-DEVICE", name: "Phòng Kỹ thuật - Thiết bị" },
};

const poIssued = z.object({
  kd_po_id: z.number().int(),
  kd_po_code: z.string().min(1),
  factory_unit: z.enum(FACTORY_UNITS),
  ship_mode: z.enum(["TO_KD", "DROP_SHIP"]),
  ship_to: z.record(z.unknown()).nullable().optional(),
  kd_so_code: z.string().nullable().optional(),
  requested_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  notes: z.string().nullable().optional(),
  lines: z
    .array(
      z.object({
        line_index: z.number().int().min(0),
        product_code: z.string().min(1),
        product_name: z.string().nullable().optional(),
        unit: z.string().nullable().optional(),
        quantity: z.number().positive(),
        unit_price: z.number().min(0),
        supply_form: z.string().nullable().optional(),
        tube_code: z.string().nullable().optional(),
        specification: z.string().nullable().optional(),
        notes: z.string().nullable().optional(),
      })
    )
    .min(1),
});

async function ensureFactoryDepartmentUnit(tx: Tx, factoryUnit: (typeof FACTORY_UNITS)[number]) {
  let unit = (
    await tx.query(
      "SELECT id, code, name, module_key FROM core.org_unit WHERE module_key = $1 AND unit_type = 'DEPARTMENT' AND status = 'ACTIVE' ORDER BY created_at LIMIT 1",
      [factoryUnit]
    )
  ).rows[0];
  if (unit) return unit;

  let company = (
    await tx.query("SELECT id FROM core.org_unit WHERE unit_type = 'COMPANY' ORDER BY created_at LIMIT 1")
  ).rows[0];
  if (!company) {
    company = (
      await tx.query(
        `INSERT INTO core.org_unit (code, name, unit_type, status)
         VALUES ('ABT-CORP', 'Công ty Y Sinh ABT', 'COMPANY', 'ACTIVE')
         ON CONFLICT (code) DO UPDATE SET status = 'ACTIVE'
         RETURNING id`
      )
    ).rows[0];
  }

  const def = DEPARTMENT_DEFAULTS[factoryUnit];
  unit = (
    await tx.query(
      `INSERT INTO core.org_unit (code, name, unit_type, parent_id, module_key, status)
       VALUES ($1, $2, 'DEPARTMENT', $3, $4, 'ACTIVE')
       ON CONFLICT (code) DO UPDATE SET module_key = EXCLUDED.module_key, status = 'ACTIVE', name = EXCLUDED.name
       RETURNING id, code, name, module_key`,
      [def.code, def.name, company.id, factoryUnit]
    )
  ).rows[0];
  return unit;
}

async function resolveOrCreateMasterItemForPoLine(
  tx: Tx,
  factoryUnit: (typeof FACTORY_UNITS)[number],
  line: { product_code: string; product_name?: string | null; unit?: string | null }
) {
  const code = String(line.product_code || "").trim();
  const existing = (
    await tx.query(
      `SELECT id, code, name, base_uom, kd_item_code
         FROM master.item
        WHERE status = 'ACTIVE'
          AND (upper(kd_item_code) = upper($1) OR upper(code) = upper($1))
        ORDER BY (upper(kd_item_code) = upper($1)) DESC, created_at ASC
        LIMIT 1`,
      [code]
    )
  ).rows[0];

  if (existing) {
    const canonicalKdCode = existing.code && existing.code.toUpperCase() === code.toUpperCase() ? existing.code : code;
    if (!existing.kd_item_code) {
      await tx.query("SAVEPOINT sp_set_kd_item_code");
      try {
        await tx.query(
          `UPDATE master.item
              SET kd_item_code = $2
            WHERE id = $1
              AND NOT EXISTS (
                SELECT 1 FROM master.item m2
                 WHERE m2.kd_item_code = $2 AND m2.id <> $1
              )`,
          [existing.id, canonicalKdCode]
        );
        await tx.query("RELEASE SAVEPOINT sp_set_kd_item_code");
      } catch {
        await tx.query("ROLLBACK TO SAVEPOINT sp_set_kd_item_code").catch(() => {});
      }
    }
    return existing;
  }

  // Không tự động sinh đơn vị tính hoặc mã hàng hóa giả khi chưa khai báo trên danh mục ERP gốc.
  return null;
}

const MOD_BRACKET_TOKEN_RE = /^(FAM|HEX|TET|JOE|VIC|ROX|TXR|TAMRA|CY3|CY5|CY5\.5|CY7|AF\d+|BHQ[0-3]?|MGB|BIOTIN|NH2|5'|3')$/i;
const SCALE_OR_META_LABEL_RE = /^(\d+\s*(?:nmol|umol|µmol|od|base|bp|nt)|desalt|opc|hplc|page|liquid|lyophilized|đông\s*khô|dung\s*dịch)$/i;

export function extractOligoLabelAndSeq(
  specRaw: unknown,
  notesRaw: unknown,
  productNameRaw?: unknown
): { seqLabel: string; rawSeq: string } {
  const spec = String(specRaw || "").trim();
  const notes = String(notesRaw || "").trim();
  const prodName = String(productNameRaw || "").trim();
  const combined = [spec, notes, prodName].filter(Boolean).join(" | ");

  const isValidLabel = (candidate: string) => {
    const c = candidate.trim();
    if (!c || c.length > 60) return false;
    if (MOD_BRACKET_TOKEN_RE.test(c)) return false;
    if (SCALE_OR_META_LABEL_RE.test(c)) return false;
    return true;
  };

  let seqLabel = "";
  // 1. Dạng phổ biến từ PO Kinh doanh: "Trình tự: (27F) - AGAGTTTG..." hoặc "Trình tự: (VpPirA-284F) - TGACTATT..."
  const parenAfterSeq = combined.match(/Trình\s*tự\s*:\s*\(([^()]{1,60})\)\s*[-–—:]\s*([^\s|;,\r\n)]+)/i);
  if (parenAfterSeq && isValidLabel(parenAfterSeq[1])) {
    seqLabel = parenAfterSeq[1].trim();
  }
  // 2. Dạng ngoặc vuông ở đầu, sau "Trình tự", hoặc trong tên dòng PO: "[27F] 5'-...-3'" / "Standard Primer ([MatK-1RKIM-f] 5'-...-3' | 50nmol)"
  const bracketWith5Prime = combined.match(/\[([^\[\]]{1,60})\]\s*[-–—:]?\s*(5['’`´]-?[^\s|;,\r\n)]+)/i);
  if (!seqLabel) {
    const startBracket = spec.match(/^\[([^\[\]]{1,60})\]/);
    if (startBracket && isValidLabel(startBracket[1])) {
      seqLabel = startBracket[1].trim();
    } else if (bracketWith5Prime && isValidLabel(bracketWith5Prime[1])) {
      seqLabel = bracketWith5Prime[1].trim();
    } else {
      const labeledMatch = combined.match(/trình\s*tự\s*\[([^\[\]]{1,60})\]/i);
      if (labeledMatch && isValidLabel(labeledMatch[1])) {
        seqLabel = labeledMatch[1].trim();
      } else {
        const anyBracket = combined.match(/\(\s*\[([^\[\]]{1,60})\]/);
        if (anyBracket && isValidLabel(anyBracket[1])) {
          seqLabel = anyBracket[1].trim();
        }
      }
    }
  }
  // 3. Dạng cặp "(Tên) - TRINHTU" bất kỳ trong spec/notes (vd: "(VpPirA-284F) - TGACTATTCTCACGATTGGACTG")
  if (!seqLabel) {
    const genericParen = combined.match(/\(([^()]{1,60})\)\s*[-–—:]\s*([A-Za-z0-9[\]/+]{6,})/);
    if (genericParen && isValidLabel(genericParen[1])) {
      const cleanedRight = genericParen[2]
        .replace(/\[[^\]]+\]/g, "")
        .replace(/\/[^/]+\//g, "")
        .replace(/5['’`´]?|3['’`´]?/g, "")
        .replace(/[-+\s()]/g, "");
      if (/^[ACGTUIRYSWKMBDHVN]{6,}$/i.test(cleanedRight)) {
        seqLabel = genericParen[1].trim();
      }
    }
  }
  // 4. Dạng key=value: "Tên: 27F" hoặc "name=27F"
  if (!seqLabel) {
    const kvName = combined.match(/(?:^|[|;\s])(?:tên(?:\s*trình\s*tự)?|name)\s*[:=]\s*([^|;\r\n()]{1,60})/i);
    if (kvName && isValidLabel(kvName[1])) {
      seqLabel = kvName[1].trim();
    }
  }
  // 5. Ghi chú dòng hàng (line_notes) chứa tên trình tự trực tiếp (VD: "Pm0762-F", "Pm0762-R", "Pm1231-F")
  if (!seqLabel && notes) {
    const cleanedNote = notes
      .replace(/\[Phân phối hãng[^\]]*\]/gi, "")
      .replace(/Trình\s*tự\s*:\s*[^|\r\n;]+/gi, "")
      .trim();
    const noteSegments = cleanedNote
      .split(/[|\r\n;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const seg of noteSegments) {
      const strippedSeq = seg
        .replace(/\[[^\]]+\]/g, "")
        .replace(/\/[^/]+\//g, "")
        .replace(/5['’`´]?|3['’`´]?/g, "")
        .replace(/[-+\s()]/g, "");
      if (/^[ACGTUIRYSWKMBDHVN]{8,}$/i.test(strippedSeq)) continue;
      if (isValidLabel(seg)) {
        seqLabel = seg;
        break;
      }
    }
  }

  let rawSeq = "";
  const explicitMatches = Array.from(combined.matchAll(/Trình\s*tự\s*:\s*([^|\r\n;]+)/gi)).map((m) => m[1].trim());
  const fivePrimeMatches = Array.from(combined.matchAll(/5['’`´]-[A-Za-z0-9[\]/+-]{6,}?(?:-3['’`´])?(?=[\s|;,\r\n)]|$)/gi)).map((m) =>
    m[0].trim()
  );
  const rawCandidates = [
    ...(parenAfterSeq?.[2] ? [parenAfterSeq[2].trim()] : []),
    ...(bracketWith5Prime?.[2] ? [bracketWith5Prime[2].trim()] : []),
    ...explicitMatches,
    ...fivePrimeMatches,
    ...combined
      .replace(/^\[([^\[\]]{1,60})\]\s*/, "")
      .split(/[|\r\n;]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  ];

  for (const rawCand of rawCandidates) {
    // Gỡ phần tên trình tự ở đầu dạng "(27F) - AGAGTT..." và dấu ")" thừa ở cuối chuỗi "(100nmol | Trình tự: ...)"
    let cand = rawCand
      .replace(/^\([^()]{1,60}\)\s*[-–—:]\s*/, "")
      .replace(/^\[[^\[\]]{1,60}\]\s*[-–—:]\s*/, "")
      .replace(/\)+$/g, "")
      .trim();
    if (!cand) continue;
    const cleaned = cand
      .replace(/\[[^\]]+\]/g, "")
      .replace(/\/[^/]+\//g, "")
      .replace(/5['’`´]?/g, "")
      .replace(/3['’`´]?/g, "")
      .replace(/[-+\s()]/g, "");
    if (/^[ACGTUIRYSWKMBDHVN]{6,}$/i.test(cleaned)) {
      rawSeq = cand.replace(/\s+/g, "");
      break;
    }
  }

  return { seqLabel, rawSeq };
}

function inferOligoScaleNmol(skus: string[], text: string): number | null {
  for (const sku of skus) {
    const m = String(sku || "").match(/\.(50|100|200|250|500|1000)$/i);
    if (m) return Number(m[1]);
  }
  const nmMatch = text.match(/\b(50|100|200|250|500|1000)\s*nmol\b/i);
  return nmMatch ? Number(nmMatch[1]) : null;
}

function countOligoBaseLen(rawSeq: string): number {
  return String(rawSeq || "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/^5['′]?-?/i, "")
    .replace(/-?3['′]?$/i, "")
    .replace(/[^A-Za-z]/g, "").length;
}

function inferOligoPurification(skus: string[], text: string, rawSeq?: string): "DESALT" | "OPC" | "HPLC" | "PAGE" {
  const hasHplcSku = skus.some((s) =>
    /^(PUR-02|PRI-05\.|[A-Za-z0-9-]+-Primer\.|FAM\.100|HEX\.100|TEX\.100|CY5\.100|Cy3-BHQ2\.|ROX-BHQ2\.|VIC-BHQ1\.|AF568-BHQ2\.|AF647-BHQ2\.|FAM-TAMRA\.|HEX-TAMRA\.|VIC-TAMRA\.|FAM-MGB\.|HEX-MGB\.|VIC-MGB\.)/i.test(
      s
    )
  );
  if (hasHplcSku || /\bHPLC\b/i.test(text)) return "HPLC";
  if (skus.some((s) => /^(PUR-03|PRI-04\.)/i.test(s)) || /\bPAGE\b/i.test(text)) return "PAGE";
  // Cartridge / Cartrige (PUR-01) và Long Primer 35–60 base (PRI-03.*) tương ứng phương pháp tinh sạch OPC
  if (
    skus.some((s) => /^(PUR-01|PRI-03\.)/i.test(s)) ||
    /\b(OPC|Cartridge|Cartrige)\b/i.test(text)
  ) {
    return "OPC";
  }
  if (/\b(Desalt|Khử\s*muối|Khu\s*muoi|Loại\s*muối|Loai\s*muoi)\b/i.test(text)) {
    return "DESALT";
  }
  // Mặc định theo độ dài chuẩn của bảng giá ABT (≤ 34 nt: DESALT; 35–60 nt: OPC; > 60 nt: PAGE)
  const baseLen = countOligoBaseLen(rawSeq || "");
  if (baseLen >= 61) return "PAGE";
  if (baseLen >= 35) return "OPC";
  return "DESALT";
}

const DYE_OR_PROBE_DEFAULT_LYO_SKU_RE =
  /^(?:[A-Za-z0-9-]+-Primer\.\d+|(?:FAM|HEX|TEX|CY5|Cy3-BHQ2|ROX-BHQ2|VIC-BHQ1|AF568-BHQ2|AF647-BHQ2|FAM-TAMRA|HEX-TAMRA|VIC-TAMRA|FAM-MGB|HEX-MGB|VIC-MGB)\.\d+)$/i;
const FLUOR_OR_QUENCHER_TAG_RE =
  /(?:\[|\/)(?:5'|3')?(?:6-)?(?:FAM|HEX|TET|JOE|VIC|ROX|TXR|TEX|TAMRA|CY3|CY5(?:\.5)?|CY7|AF\d{3}|BHQ[0-3]?|MGB)(?:\]|\/)/i;

/**
 * Suy luận định dạng bàn giao Oligo (`LYOPHILIZED` = Đông khô | `LIQUID` = Dung dịch) từ danh sách mã SKU, phương pháp tinh sạch & mô tả PO:
 * - Mọi trình tự tinh sạch **HPLC** (`PUR-02`, `PRI-05.*`, Dye Primer `*-Primer.*`, TaqMan Probe...) mặc định bàn giao dạng **Đông khô (`LYOPHILIZED`)**
 *   (trừ khi ghi chú yêu cầu rõ pha sẵn / dung dịch).
 * - Primer không tinh sạch HPLC (`DESALT`, `OPC`/Cartridge, `PAGE`, Biotin/NH2 không HPLC...) mặc định là **Dung dịch (`LIQUID`)** —
 *   CHỈ **Đông khô (`LYOPHILIZED`)** khi PO đặt mã **`PRE-01`** hoặc ghi chú yêu cầu đông khô.
 */
export function inferOligoFormat(
  skus: string[],
  text: string,
  rawSeq?: string,
  hasSharedPoLyoSku = false,
  resolvedPurification?: string | null
): "LYOPHILIZED" | "LIQUID" {
  const hasLyoSku = hasSharedPoLyoSku || skus.some((s) => /^PRE-01$/i.test(String(s || "").trim()));
  if (hasLyoSku) return "LYOPHILIZED";

  const explicitLiquid =
    /(?<![\p{L}\p{N}])(liquid|dung\s*dịch|dung\s*dich|pha\s*loãng|pha\s*loang|pha\s*sẵn|pha\s*san|dạng\s*nước|dang\s*nuoc)(?![\p{L}\p{N}])/iu.test(
      text
    ) && !/không\s*(?:pha|dung\s*dịch|dung\s*dich)/iu.test(text);
  if (explicitLiquid) return "LIQUID";

  const explicitLyo =
    /(?<![\p{L}\p{N}])(lyophili[sz]ed|đông\s*khô|dong\s*kho|sấy\s*khô|say\s*kho|dạng\s*khô|dang\s*kho)(?![\p{L}\p{N}])/iu.test(
      text
    ) && !/không\s*(?:đông\s*khô|dong\s*kho|lyophili[sz]ed)/iu.test(text);
  if (explicitLyo) return "LYOPHILIZED";

  const effPurif = String(resolvedPurification || "").trim().toUpperCase() || inferOligoPurification(skus, text, rawSeq);
  if (effPurif === "HPLC") return "LYOPHILIZED";

  const isDyeOrProbeBySku = skus.some((s) => DYE_OR_PROBE_DEFAULT_LYO_SKU_RE.test(String(s || "").trim()));
  const isDyeOrProbeBySeq = Boolean(rawSeq && FLUOR_OR_QUENCHER_TAG_RE.test(rawSeq));
  if (isDyeOrProbeBySku || isDyeOrProbeBySeq) return "LYOPHILIZED";

  return "LIQUID";
}

async function ensureDownstreamDepartmentOrder(
  tx: Tx,
  factoryUnit: (typeof FACTORY_UNITS)[number],
  unit: { id: string; code: string; name: string },
  order: any
) {
  if (factoryUnit !== "OLIGO") {
    // Nếu PO trước đó từng đi qua Phòng Tổng hợp Oligo rồi đổi sang Kit/Thiết bị,
    // phải gỡ liên kết (và tự động hủy nếu chưa có trình tự) Đơn Oligo mồ côi.
    await tx.query(
      `UPDATE oligo.oligo_order oo
          SET internal_order_id = NULL,
              status = CASE
                WHEN oo.status NOT IN ('COMPLETED', 'DELIVERED', 'CANCELLED')
                 AND NOT EXISTS (
                   SELECT 1 FROM oligo.oligo_sequence os
                    WHERE os.order_id = oo.id AND os.status <> 'CANCELLED'
                 )
                THEN 'CANCELLED'
                ELSE oo.status
              END,
              notes = CASE
                WHEN oo.status NOT IN ('COMPLETED', 'DELIVERED', 'CANCELLED')
                 AND NOT EXISTS (
                   SELECT 1 FROM oligo.oligo_sequence os
                    WHERE os.order_id = oo.id AND os.status <> 'CANCELLED'
                 )
                THEN COALESCE(NULLIF(trim(oo.notes), '') || E'\n', '') || '[Tự động hủy do PO đã chuyển sang ' || $2 || ']'
                ELSE oo.notes
              END,
              version = oo.version + 1,
              updated_at = now()
        WHERE oo.internal_order_id = $1`,
      [order.id, unit.name]
    );
  }
  if (factoryUnit === "OLIGO") {
    const existingOligo = (
      await tx.query("SELECT id, customer_label FROM oligo.oligo_order WHERE internal_order_id = $1 LIMIT 1", [order.id])
    ).rows[0];
    let oligoOrderId: string | undefined = existingOligo?.id;
    const shipToName = order.ship_to?.name ? String(order.ship_to.name).trim() : "";
    if (!oligoOrderId) {
      const firstLine = (
        await tx.query("SELECT * FROM intake.internal_order_line WHERE order_id = $1 ORDER BY line_no LIMIT 1", [order.id])
      ).rows[0];
      const reqDate = order.requested_date ? String(order.requested_date).slice(0, 10) : addDays(vnToday(), 7);
      const dueDate = reqDate >= vnToday() ? reqDate : addDays(vnToday(), 7);
      const createdOligo = await createOligoOrder(
        tx,
        SYSTEM_ACTOR,
        {
          org_unit_id: unit.id,
          internal_order_id: order.id,
          customer_label: shipToName || firstLine?.kd_item_name || "Khách hàng Kinh doanh",
          due_date: dueDate,
          notes: order.notes || `Đơn Tổng hợp Oligo tự động chuyển từ Phòng Kinh doanh`,
        },
        { trustedSystem: true }
      );
      oligoOrderId = createdOligo.id;
    } else if (shipToName && (!existingOligo.customer_label || /^PO\b/i.test(String(existingOligo.customer_label)))) {
      await tx.query("UPDATE oligo.oligo_order SET customer_label = $2, updated_at = now() WHERE id = $1", [
        oligoOrderId,
        shipToName,
      ]);
    }

    const existingSeqCount = Number(
      (await tx.query("SELECT count(*)::int AS c FROM oligo.oligo_sequence WHERE order_id = $1", [oligoOrderId])).rows[0]?.c ?? 0
    );
    if (existingSeqCount === 0 && oligoOrderId) {
      const poLines = (
        await tx.query(
          "SELECT line_no, kd_item_code, kd_item_name, qty::float AS qty, specification, line_notes FROM intake.internal_order_line WHERE order_id = $1 ORDER BY line_no",
          [order.id]
        )
      ).rows;
      const groups = new Map<string, { label: string; fallbackName: string; rawSeq: string; skus: string[]; textParts: string[] }>();
      let sharedUnlabeledPre01Qty = 0;
      for (const ln of poLines) {
        const sku = String(ln.kd_item_code || "").trim();
        const { seqLabel, rawSeq } = extractOligoLabelAndSeq(ln.specification, ln.line_notes, ln.kd_item_name);
        if (!seqLabel && !rawSeq) {
          if (/^PRE-01$/i.test(sku)) {
            sharedUnlabeledPre01Qty += Math.max(1, Number(ln.qty) || 1);
          }
          continue;
        }
        const key = seqLabel ? `LBL:${seqLabel.toUpperCase()}` : `SEQ:${rawSeq.toUpperCase()}`;
        const cur = groups.get(key) ?? {
          label: seqLabel,
          fallbackName: `Oligo ${ln.line_no}`,
          rawSeq: "",
          skus: [],
          textParts: [],
        };
        if (sku) cur.skus.push(sku);
        if (!cur.label && seqLabel) cur.label = seqLabel;
        if (!cur.rawSeq && rawSeq) cur.rawSeq = rawSeq;
        if (ln.kd_item_name) cur.textParts.push(String(ln.kd_item_name));
        if (ln.specification) cur.textParts.push(String(ln.specification));
        if (ln.line_notes) cur.textParts.push(String(ln.line_notes));
        groups.set(key, cur);
      }

      const seqGroups = [...groups.values()].filter((g) => Boolean(g.rawSeq));
      const hasSharedPoLyo =
        sharedUnlabeledPre01Qty > 0 && (seqGroups.length <= 1 || sharedUnlabeledPre01Qty >= seqGroups.length);
      if (seqGroups.length > 0) {
        await tx.query("SAVEPOINT sp_kd_oligo_seqs");
        try {
          const activeScales = (
            await tx.query("SELECT code, synth_nmol FROM oligo.scale WHERE status = 'ACTIVE' ORDER BY sort_order ASC, synth_nmol ASC")
          ).rows;
          if (activeScales.length > 0) {
            const defaultScale =
              activeScales.find((s) => String(s.code).toUpperCase() === "100NMOL")?.code || String(activeScales[0].code);
            const linesText = seqGroups
              .map((g, idx) => {
                const combined = g.textParts.join(" | ");
                const wantNmol = inferOligoScaleNmol(g.skus, combined);
                const matchedScale = wantNmol
                  ? activeScales.find(
                      (s) => Number(s.synth_nmol) === wantNmol || String(s.code).toUpperCase().startsWith(`${wantNmol}NMOL`)
                    )?.code
                  : undefined;
                const scaleCode = matchedScale || defaultScale;
                const purif = inferOligoPurification(g.skus, combined, g.rawSeq);
                const format = inferOligoFormat(g.skus, combined, g.rawSeq, hasSharedPoLyo, purif);
                const seqName = (g.label || g.fallbackName || `Oligo ${idx + 1}`).replace(/[;\t\r\n]+/g, " ").slice(0, 120);
                const cleanSeq = g.rawSeq.replace(/[;\t\r\n]+/g, "");
                return `${seqName}; ${cleanSeq}; ${scaleCode}; ${purif}; ${format}`;
              })
              .join("\n");

            await addSequences(
              tx,
              SYSTEM_ACTOR,
              oligoOrderId,
              {
                text: linesText,
                defaults: { scale_code: defaultScale, purification: "DESALT", format: "LIQUID" },
              },
              { trustedSystem: true }
            );
          }
          await tx.query("RELEASE SAVEPOINT sp_kd_oligo_seqs");
        } catch (err) {
          await tx.query("ROLLBACK TO SAVEPOINT sp_kd_oligo_seqs").catch(() => {});
          console.warn("[kdEvents] Skipped auto-populating oligo sequences:", err);
        }
      }
    } else if (oligoOrderId) {
      // Nếu đơn Oligo đã tồn tại với tên fallback dạng "Standard Primer ... (50nmol | Trình tự: ...)"
      // và PO/SO có ghi chú hoặc tên trình tự rõ ràng (VD: Pm0762-F), tự động cập nhật lại tên trình tự.
      const poLines = (
        await tx.query(
          "SELECT line_no, kd_item_code, kd_item_name, specification, line_notes FROM intake.internal_order_line WHERE order_id = $1 ORDER BY line_no",
          [order.id]
        )
      ).rows;
      const labelByNormSeq = new Map<string, string>();
      const normSeq = (s: string) => s.replace(/\[[^\]]+\]/g, "").replace(/[^A-Za-z]/g, "").toUpperCase();
      for (const ln of poLines) {
        const { seqLabel, rawSeq } = extractOligoLabelAndSeq(ln.specification, ln.line_notes, ln.kd_item_name);
        if (seqLabel && rawSeq) {
          const k = normSeq(rawSeq);
          if (k.length >= 6 && !labelByNormSeq.has(k)) {
            labelByNormSeq.set(k, seqLabel.slice(0, 120));
          }
        }
      }
      if (labelByNormSeq.size > 0) {
        const existingSeqs = (
          await tx.query(
            "SELECT id, name, sequence_5_3 FROM oligo.oligo_sequence WHERE order_id = $1 AND status <> 'CANCELLED'",
            [oligoOrderId]
          )
        ).rows;
        for (const s of existingSeqs) {
          const curName = String(s.name || "");
          if (!/Trình\s*tự\s*:/i.test(curName)) continue;
          const nextLabel = labelByNormSeq.get(normSeq(String(s.sequence_5_3 || "")));
          if (nextLabel && nextLabel !== curName) {
            await tx.query(
              "UPDATE oligo.oligo_sequence SET name = $2, version = version + 1, updated_at = now() WHERE id = $1",
              [s.id, nextLabel]
            );
          }
        }
      }
    }
  } else if (factoryUnit === "DEVICE") {
    const linesRows = (
      await tx.query(
        `SELECT l.*, i.code AS item_code, i.name AS item_name
           FROM intake.internal_order_line l
           LEFT JOIN master.item i ON i.id = l.item_id
          WHERE l.order_id = $1 ORDER BY l.line_no`,
        [order.id]
      )
    ).rows;
    for (const ln of linesRows) {
      await ensureDeviceModelForPoLine(tx, SYSTEM_ACTOR, order, ln);
    }
  }
}

const CANONICAL_KD_SKU_RENAMES: Record<string, string> = {
  "SQS-203A": "MQS-203A",
  "SQS-202A": "MQS-202A",
  "SQS-112A": "SQS-112A",
};

function normalizeCanonicalKdSkuCode(rawCode: string): string {
  const trimmed = String(rawCode || "").trim();
  return CANONICAL_KD_SKU_RENAMES[trimmed.toUpperCase()] ?? trimmed;
}

async function receivePo(tx: Tx, payload: unknown): Promise<void> {
  await ensureInternalOrderLineKitSpecColumns(tx);
  const p = poIssued.parse(payload);
  for (const ln of p.lines) {
    ln.product_code = normalizeCanonicalKdSkuCode(ln.product_code);
  }
  const unit = await ensureFactoryDepartmentUnit(tx, p.factory_unit);

  const existing = (
    await tx.query("SELECT * FROM intake.internal_order WHERE kd_po_code = $1 FOR UPDATE", [p.kd_po_code])
  ).rows[0];

  if (existing) {
    const updatedOrder = (
      await tx.query(
        `UPDATE intake.internal_order
            SET org_unit_id = $2,
                ship_mode = $3,
                ship_to = COALESCE($4::jsonb, ship_to),
                kd_so_code = COALESCE($5, kd_so_code),
                requested_date = COALESCE($6::date, requested_date),
                notes = COALESCE($7, notes),
                updated_at = now()
          WHERE id = $1
          RETURNING *`,
        [
          existing.id,
          unit.id,
          p.ship_mode,
          p.ship_to ? JSON.stringify(p.ship_to) : null,
          p.kd_so_code ?? null,
          p.requested_date ?? null,
          p.notes ?? null,
        ]
      )
    ).rows[0];

    const hasProdOrder = (
      await tx.query(
        "SELECT 1 FROM kit.production_order WHERE internal_order_line_id IN (SELECT id FROM intake.internal_order_line WHERE order_id = $1) LIMIT 1",
        [existing.id],
      )
    ).rowCount;
    if (["RECEIVED", "ACCEPTED"].includes(String(existing.status)) && !hasProdOrder) {
      await tx.query("DELETE FROM intake.internal_order_line WHERE order_id = $1", [existing.id]);
      let n = 0;
      for (const l of p.lines) {
        const item = await resolveOrCreateMasterItemForPoLine(tx, p.factory_unit, l);
        const ks = kitSpecOf({
          supply_form: l.supply_form,
          tube_code: l.tube_code,
          specification: `${l.specification ?? ""} ${l.product_name ?? ""}`,
          notes: l.notes,
        });
        const mapped = kitSpecToFactorySupplyAndTube(ks);
        await tx.query(
          `INSERT INTO intake.internal_order_line (order_id, line_no, kd_line_index, kd_item_code, kd_item_name, kd_unit, item_id, qty, transfer_price, supply_form, tube_code, specification, line_notes, accessory_set)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [
            existing.id,
            ++n,
            l.line_index,
            l.product_code,
            l.product_name ?? item?.name ?? l.product_code,
            l.unit ?? item?.base_uom ?? null,
            item?.id ?? null,
            l.quantity,
            l.unit_price,
            mapped.supply_form ?? l.supply_form ?? null,
            mapped.tube_code ?? l.tube_code ?? null,
            l.specification ?? null,
            l.notes ?? null,
            ks.accessorySet ?? null,
          ]
        );
      }
    }

    await ensureDownstreamDepartmentOrder(tx, p.factory_unit, unit, updatedOrder);
    await enqueueEvent(tx, "FactoryOrderProgress", {
      kd_po_code: p.kd_po_code,
      order_code: updatedOrder.code,
      status: updatedOrder.status,
      committed_date: updatedOrder.committed_date ? String(updatedOrder.committed_date).slice(0, 10) : null,
    });
    return;
  }

  const code = await nextNumber(tx, "INTERNAL_ORDER");
  const reqDate = p.requested_date ?? addDays(vnToday(), 7);
  const order = (
    await tx.query(
      `INSERT INTO intake.internal_order (code, kd_po_id, kd_po_code, org_unit_id, ship_mode, ship_to, kd_so_code, requested_date, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [code, p.kd_po_id, p.kd_po_code, unit.id, p.ship_mode, p.ship_to ? JSON.stringify(p.ship_to) : null, p.kd_so_code ?? null, reqDate, p.notes ?? null]
    )
  ).rows[0];
  let n = 0;
  for (const l of p.lines) {
    const item = await resolveOrCreateMasterItemForPoLine(tx, p.factory_unit, l);
    const ks = kitSpecOf({
      supply_form: l.supply_form,
      tube_code: l.tube_code,
      specification: `${l.specification ?? ""} ${l.product_name ?? ""}`,
      notes: l.notes,
    });
    const mapped = kitSpecToFactorySupplyAndTube(ks);
    await tx.query(
      `INSERT INTO intake.internal_order_line (order_id, line_no, kd_line_index, kd_item_code, kd_item_name, kd_unit, item_id, qty, transfer_price, supply_form, tube_code, specification, line_notes, accessory_set)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        order.id,
        ++n,
        l.line_index,
        l.product_code,
        l.product_name ?? item?.name ?? l.product_code,
        l.unit ?? item?.base_uom ?? null,
        item?.id ?? null,
        l.quantity,
        l.unit_price,
        mapped.supply_form ?? l.supply_form ?? null,
        mapped.tube_code ?? l.tube_code ?? null,
        l.specification ?? null,
        l.notes ?? null,
        ks.accessorySet ?? null,
      ]
    );
  }
  await ensureDownstreamDepartmentOrder(tx, p.factory_unit, unit, order);
  await enqueueEvent(tx, "FactoryOrderProgress", {
    kd_po_code: p.kd_po_code,
    order_code: order.code,
    status: order.status,
    committed_date: order.committed_date ? String(order.committed_date).slice(0, 10) : null,
  });
  await writeAudit(tx, SYSTEM_ACTOR, { entityType: "internal_order", entityId: order.id, action: "receive", changes: { kd_po_code: [null, p.kd_po_code], department: [null, unit.name], lines: [null, p.lines.length] } });
  await notifyNewOrder(tx, order);
}

export async function getFactoryInternalOrderSummary(kdPoCode: string): Promise<{
  code: string;
  status: string;
  committed_date: string | null;
  module_key: string | null;
  department_name: string | null;
} | null> {
  return withTransaction(async (tx) => {
    const row = (
      await tx.query(
        `SELECT o.code, o.status, o.committed_date, u.module_key, u.name AS department_name
           FROM intake.internal_order o
           LEFT JOIN core.org_unit u ON u.id = o.org_unit_id
          WHERE o.kd_po_code = $1
          LIMIT 1`,
        [kdPoCode]
      )
    ).rows[0];
    if (!row) return null;
    return {
      code: row.code,
      status: row.status,
      committed_date: row.committed_date ? String(row.committed_date).slice(0, 10) : null,
      module_key: row.module_key ?? null,
      department_name: row.department_name ?? null,
    };
  });
}

export async function getFactoryInternalOrderSummariesByPoCodes(kdPoCodes: string[]): Promise<
  Map<
    string,
    {
      code: string;
      status: string;
      committed_date: string | null;
      module_key: string | null;
      department_name: string | null;
    }
  >
> {
  const map = new Map<
    string,
    {
      code: string;
      status: string;
      committed_date: string | null;
      module_key: string | null;
      department_name: string | null;
    }
  >();
  const unique = Array.from(new Set(kdPoCodes.map((c) => String(c || "").trim()).filter(Boolean)));
  if (unique.length === 0) return map;
  return withTransaction(async (tx) => {
    const rows = (
      await tx.query(
        `SELECT o.kd_po_code, o.code, o.status, o.committed_date, u.module_key, u.name AS department_name
           FROM intake.internal_order o
           LEFT JOIN core.org_unit u ON u.id = o.org_unit_id
          WHERE o.kd_po_code = ANY($1::text[])
            AND o.status <> 'CANCELLED'`,
        [unique]
      )
    ).rows;
    for (const row of rows) {
      map.set(String(row.kd_po_code), {
        code: row.code,
        status: row.status,
        committed_date: row.committed_date ? String(row.committed_date).slice(0, 10) : null,
        module_key: row.module_key ?? null,
        department_name: row.department_name ?? null,
      });
    }
    return map;
  });
}

async function cancelPo(tx: Tx, payload: any): Promise<void> {
  const o = (await tx.query("SELECT id, status, version, org_unit_id, code FROM intake.internal_order WHERE kd_po_code = $1 FOR UPDATE", [payload.kd_po_code])).rows[0];
  if (!o || ["CANCELLED", "REJECTED", "CLOSED"].includes(o.status)) return;
  try {
    await runTransition(tx, orderMachine, SYSTEM_ACTOR, { id: o.id, action: "cancel", expectedVersion: o.version, reason: `Kinh doanh hủy PO: ${payload.reason ?? ""}` });
  } catch {
    // already shipped or in delivery: the department must settle it with Kinh doanh
    await notifyUsers(tx, await usersWithPermission(tx, "intake.order.accept", o.org_unit_id), {
      type: "INTERNAL_ORDER_CANCEL_CONFLICT",
      title: `Kinh doanh hủy PO ${payload.kd_po_code} nhưng đơn ${o.code} đã giao hàng`,
      entityType: "internal_order",
      entityId: o.id,
      orgUnitId: o.org_unit_id,
      sourceKey: `cancel:${o.id}`,
    });
  }
}

async function acknowledgeShipment(tx: Tx, payload: any): Promise<void> {
  const s = (await tx.query("SELECT id, order_id, status FROM intake.shipment WHERE id = $1 FOR UPDATE", [payload.shipment_id])).rows[0];
  if (!s || s.status === "ACKNOWLEDGED") return;
  await tx.query(
    "UPDATE intake.shipment SET status = 'ACKNOWLEDGED', kd_acknowledged_at = now(), kd_inbound_code = $2, version = version + 1, updated_at = now() WHERE id = $1",
    [s.id, payload.inbound_code ?? null]
  );
  await writeAudit(tx, SYSTEM_ACTOR, { entityType: "shipment", entityId: s.id, action: "kd_acknowledge", changes: { status: [s.status, "ACKNOWLEDGED"], inbound: [null, payload.inbound_code ?? null] } });
  await syncOrderStatus(tx, SYSTEM_ACTOR, s.order_id);
}

/**
 * Entry point for messages from Kinh doanh. Runs in its own transaction; the event id is recorded in
 * core.inbox_event in that same transaction, so a redelivered message has no second effect.
 */
export async function handleKdEvent(event: BridgeEvent): Promise<"processed" | "duplicate"> {
  return withTransaction(async (tx) => {
    const fresh = await tx.query("INSERT INTO core.inbox_event (event_id, source, event_type) VALUES ($1, 'KD', $2) ON CONFLICT DO NOTHING RETURNING event_id", [
      event.event_id,
      event.event_type,
    ]);
    if (!fresh.rowCount) return "duplicate";
    if (event.event_type === "KdPoIssued") await receivePo(tx, event.payload);
    else if (event.event_type === "KdPoCancelled") await cancelPo(tx, event.payload);
    else if (event.event_type === "KdShipmentAcknowledged") await acknowledgeShipment(tx, event.payload);
    else throw new Error(`Loại sự kiện không hỗ trợ: ${event.event_type}`);
    return "processed";
  });
}


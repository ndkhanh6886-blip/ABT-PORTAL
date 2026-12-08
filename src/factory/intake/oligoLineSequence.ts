import type { Tx } from "../core/db";
import { linesTotal, loadPriceConfig, orderSequenceLines, type PriceConfig } from "../oligo/pricing";

/**
 * Thông tin trình tự Oligo (mã trình tự, NSX, đơn giá 1 trình tự) cho một dòng phiếu giao Oligo:
 * lấy trong các trình tự của phiếu giao Oligo gắn với shipment, ưu tiên khớp trực tiếp theo lot_id,
 * rồi đến chuỗi base nằm trong mô tả dòng PO, rồi đến tên trình tự; nếu phiếu chỉ có một trình tự thì dùng luôn.
 * Cần các alias `s` (shipment), `ol` (internal_order_line) và `l` (inv.lot).
 */
export const OLIGO_LINE_SEQUENCE_SQL = `
  SELECT q.sequence_id, q.code, q.seq_name, q.base_count, q.tube_count, q.mfg_date, q.seq_price, q.pricing_type, q.price_percentage,
         q.raw_sequence, q.normalized_sequence, q.scale_code, q.purification, q.format, q.product_type
    FROM (
    SELECT os.id AS sequence_id,
           os.code,
           os.name AS seq_name,
           os.base_count::int AS base_count,
           COALESCE(di.tube_count, 1)::int AS tube_count,
           os.price::float AS seq_price,
           oo.pricing_type,
           oo.price_percentage::float AS price_percentage,
           os.raw_sequence,
           os.normalized_sequence,
           os.scale_code,
           os.purification,
           os.format,
           os.product_type,
           COALESCE(
             (SELECT pp.mfg_date FROM oligo.post_process pp
               WHERE pp.sequence_id = os.id AND pp.status <> 'VOID' AND pp.mfg_date IS NOT NULL ORDER BY pp.id DESC LIMIT 1),
             (SELECT mpp.mfg_date FROM oligo.oligo_pool pl JOIN oligo.post_process mpp ON mpp.sequence_id = pl.master_sequence_id
               WHERE pl.id = os.pool_id AND mpp.status <> 'VOID' AND mpp.mfg_date IS NOT NULL ORDER BY mpp.id DESC LIMIT 1)
           ) AS mfg_date,
           CASE
             WHEN l.origin_entity_type = 'OLIGO_SEQUENCE' AND l.origin_entity_id = os.id THEN 4
             WHEN length(os.normalized_sequence) >= 8
                  AND strpos(upper(regexp_replace(concat_ws(' ', ol.kd_item_name, ol.specification, ol.line_notes), '[^A-Za-z]', '', 'g')),
                             upper(regexp_replace(os.normalized_sequence, '[^A-Za-z]', '', 'g'))) > 0 THEN 3
             WHEN strpos(upper(concat_ws(' ', ol.kd_item_name, ol.specification, ol.line_notes)), '[' || upper(os.name) || ']') > 0 THEN 2
             WHEN count(*) OVER () = 1 THEN 1
             ELSE 0
           END AS score
      FROM oligo.delivery d
      JOIN oligo.delivery_item di ON di.delivery_id = d.id
      JOIN oligo.oligo_sequence os ON os.id = di.sequence_id
      LEFT JOIN oligo.oligo_order oo ON oo.id = os.order_id
     WHERE d.shipment_id = s.id
  ) q
  WHERE q.score > 0
  ORDER BY q.score DESC, q.code
  LIMIT 1`;

function stripInternalOligoFields(line: Record<string, any>) {
  delete line._oligo_seq_id;
  delete line._oligo_seq_name;
  delete line._oligo_base_count;
  delete line._oligo_tube_count;
  delete line._oligo_seq_price;
  delete line._oligo_pricing_type;
  delete line._oligo_price_pct;
  delete line._oligo_seq_str;
  delete line._oligo_scale;
  delete line._oligo_purification;
  delete line._oligo_format;
  delete line._oligo_product_type;
}

function isBaseUom(unit: unknown): boolean {
  const u = String(unit || "").trim().toLowerCase();
  return u === "base" || u === "bp" || u === "nt" || u === "nu";
}

function cleanOligoSeqName(rawName: string): string {
  const raw = String(rawName || "").trim();
  if (!raw) return "";
  const bracketed = raw.match(/\(\[([^\]]+)\]/);
  if (bracketed?.[1]?.trim()) return bracketed[1].trim();
  return (
    raw
      .replace(/\s*\([^()]*Trình\s*tự\s*:[^()]*\)\s*$/i, "")
      .replace(/\s*\|\s*Trình\s*tự\s*:.*$/i, "")
      .trim() || raw
  );
}

function parseOligoFallbackFromName(itemName: string): {
  sequenceStr: string;
  scale: string;
  purification: string;
  format: string;
} | null {
  const text = String(itemName || "");
  const seqMatch = text.match(/(?:Trình\s*tự\s*:\s*|5['’`´]-)([A-Za-z0-9+/\[\]\-_]+)(?:-3['’`´])?/i);
  const seq = seqMatch?.[1]?.trim() || "";
  if (seq.replace(/[^A-Za-z]/g, "").length < 6) return null;
  const scaleMatch = text.match(/(\d+\s*(?:nmol|umol|µmol))/i);
  const scale = scaleMatch ? scaleMatch[1].replace(/\s+/g, "").toUpperCase() : "100NMOL";
  const purMatch = text.match(/\b(HPLC|PAGE|OPC|Cartridge|Desalt)\b/i);
  const rawPur = purMatch ? purMatch[1].toUpperCase() : "DESALT";
  const purification = rawPur === "CARTRIDGE" ? "OPC" : rawPur;
  const format = /\b(?:liquid|nước|dung\s*dịch)\b/i.test(text) ? "LIQUID" : "LYOPHILIZED";
  return { sequenceStr: seq, scale, purification, format };
}

/**
 * Chuẩn hóa 2 chế độ Phiếu giao hàng CHỈ áp dụng cho Oligo (các hàng hóa khác giữ nguyên):
 * 1. `lines` (mặc định — Giao theo trình tự): gộp theo từng trình tự, không lặp nếu 1 trình tự gồm nhiều mã hàng;
 *    Tên = `<Tên trình tự> (<số base> base)`, ĐVT = `Ống`, SL = số ống, Đơn giá = đơn giá 1 trình tự theo công thức phần mềm.
 * 2. `item_lines` (Giao theo mã đặt hàng): giữ từng dòng mã hàng PO, ĐVT giữ theo mã hàng (`Base`, `Chuỗi`, `Ống`...),
 *    nếu mã hàng tính theo `Base` mà SL đang ghi theo ống thì quy đổi về số base để nhân đúng đơn giá/base.
 */
export async function enrichOligoShipmentLines<
  T extends { module_key?: string | null; kind?: string | null; lines?: any[]; item_lines?: any[] }
>(
  tx: Tx,
  shipments: T[],
  defaultModuleKey?: string | null
): Promise<T[]> {
  let cfg: PriceConfig | null = null;

  for (const s of shipments) {
    const rawLines = Array.isArray(s.lines) ? s.lines : [];
    const isOligo = (s.module_key ?? defaultModuleKey) === "OLIGO" || s.kind === "OLIGO";

    if (!isOligo) {
      for (const ln of rawLines) stripInternalOligoFields(ln);
      continue;
    }

    const itemLines: any[] = [];
    const seqLines: any[] = [];
    const seenSeqIds = new Set<string>();

    for (const ln of rawLines) {
      const originalItemName = String(ln.item_name || "");
      const originalUnit = String(ln.unit || ln.base_uom || "ĐV");
      const rawQty = Number(ln.qty || 0);
      const rawTransferPrice = Number(ln.transfer_price || 0);

      const seqId = (ln._oligo_seq_id as string | null | undefined) || null;
      const rawSeqName = String(ln._oligo_seq_name || "").trim();
      const cleanedSeqName = rawSeqName ? cleanOligoSeqName(rawSeqName) : "";
      let baseCount = Number(ln._oligo_base_count ?? 0);
      const tubeCountFromDelivery = Number(ln._oligo_tube_count ?? 0);
      const parsedFromItemName = !rawSeqName || !(baseCount > 0) ? parseOligoFallbackFromName(originalItemName) : null;
      if (!(baseCount > 0)) {
        const seqCandidate = String(ln._oligo_seq_str || parsedFromItemName?.sequenceStr || "").trim();
        if (seqCandidate) {
          baseCount = seqCandidate.replace(/\[[^\]]*\]/g, "").replace(/[^A-Za-z]/g, "").length;
        }
      }

      // 1) Dòng cho chế độ "Giao theo mã đặt hàng" (giữ mã hàng, ĐVT = Base / ĐVT mã hàng, đơn giá theo PO)
      const itemQty =
        isBaseUom(originalUnit) && baseCount > 0 && rawQty > 0 && rawQty < baseCount
          ? rawQty * baseCount
          : rawQty;
      const itemLine = {
        ...ln,
        item_name: originalItemName,
        unit: originalUnit,
        qty: itemQty,
        transfer_price: rawTransferPrice,
      };
      stripInternalOligoFields(itemLine);
      itemLines.push(itemLine);

      // 2) Dòng cho chế độ "Giao theo trình tự" (gộp theo trình tự nếu 1 trình tự có nhiều mã hàng)
      const dedupeKey = seqId || (ln.lot_code ? `lot:${ln.lot_code}` : null);
      if (dedupeKey && seenSeqIds.has(dedupeKey)) {
        continue;
      }
      if (dedupeKey) seenSeqIds.add(dedupeKey);

      let seqDisplayName = originalItemName;
      if (cleanedSeqName) {
        seqDisplayName = baseCount > 0 ? `${cleanedSeqName} (${baseCount} base)` : cleanedSeqName;
      } else if (baseCount > 0) {
        const fallbackLabel = cleanOligoSeqName(originalItemName);
        if (fallbackLabel) {
          seqDisplayName = `${fallbackLabel} (${baseCount} base)`;
        }
      }

      const seqPrice = Number(ln._oligo_seq_price ?? 0);
      const pricingType = String(ln._oligo_pricing_type || "auto");
      const pricePct = Number(ln._oligo_price_pct ?? 100);
      let resolvedSeqPrice = rawTransferPrice;

      if (seqId && (seqPrice > 0 || pricingType === "demo")) {
        resolvedSeqPrice = seqPrice;
      } else {
        const seqStr = String(ln._oligo_seq_str || "").trim();
        let computed: number | null = null;
        if (seqStr) {
          if (!cfg) cfg = await loadPriceConfig(tx);
          const prodType = String(ln._oligo_product_type || "");
          const cls =
            prodType === "AMPLICON_PLASMID"
              ? "Amplicon (Plasmid)"
              : prodType === "AMPLICON_LINEAR"
              ? "Amplicon (Linear)"
              : "DNA";
          const priceLines = orderSequenceLines({
            sequenceStr: seqStr,
            scale: String(ln._oligo_scale || "100NMOL"),
            purification: String(ln._oligo_purification || "DESALT"),
            format: String(ln._oligo_format || "LYOPHILIZED"),
            classification: cls,
            pricingType,
            pricePercentage: pricePct,
            config: cfg,
            enforceLock: false,
          });
          computed = linesTotal(priceLines);
        } else {
          const parsed = parsedFromItemName ?? parseOligoFallbackFromName(originalItemName);
          if (parsed) {
            if (!cfg) cfg = await loadPriceConfig(tx);
            const priceLines = orderSequenceLines({
              sequenceStr: parsed.sequenceStr,
              scale: parsed.scale,
              purification: parsed.purification,
              format: parsed.format,
              classification: "DNA",
              pricingType: "auto",
              pricePercentage: 100,
              config: cfg,
              enforceLock: false,
            });
            computed = linesTotal(priceLines);
          }
        }
        if (computed !== null && computed > 0) {
          resolvedSeqPrice = computed;
        }
      }

      const seqTubeQty =
        tubeCountFromDelivery > 0
          ? tubeCountFromDelivery
          : isBaseUom(originalUnit) && baseCount > 0 && rawQty >= baseCount
            ? Math.max(1, Math.round(rawQty / baseCount))
            : Math.max(1, rawQty || 1);

      const prodTypeStr = String(ln._oligo_product_type || "").toUpperCase();
      const rawSeqForDisplay = String(ln._oligo_seq_str || parsedFromItemName?.sequenceStr || "").trim();
      const isAmplicon =
        prodTypeStr === "AMPLICON_LINEAR" ||
        prodTypeStr === "AMPLICON_PLASMID" ||
        /\b(?:amplicon|lineardna|circledna)\b/i.test(`${ln.kd_item_code || ""} ${ln.item_code || ""} ${originalItemName}`);
      const showSeqUnderName = Boolean(rawSeqForDisplay) && !isAmplicon && !(baseCount > 150);

      const seqLine = {
        ...ln,
        item_name: seqDisplayName,
        sequence_5_3: showSeqUnderName ? rawSeqForDisplay : null,
        unit: "Ống",
        qty: seqTubeQty,
        transfer_price: resolvedSeqPrice,
      };
      stripInternalOligoFields(seqLine);
      seqLines.push(seqLine);
    }

    s.lines = seqLines;
    s.item_lines = itemLines;
  }

  return shipments;
}

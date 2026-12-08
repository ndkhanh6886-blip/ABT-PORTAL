import type { Tx } from "../core/db";
import { linesTotal, loadPriceConfig, orderSequenceLines, type PriceConfig } from "../oligo/pricing";

/**
 * Thông tin trình tự Oligo (mã trình tự, NSX, đơn giá 1 trình tự) cho một dòng phiếu giao Oligo:
 * lấy trong các trình tự của phiếu giao Oligo gắn với shipment, ưu tiên khớp trực tiếp theo lot_id,
 * rồi đến chuỗi base nằm trong mô tả dòng PO, rồi đến tên trình tự; nếu phiếu chỉ có một trình tự thì dùng luôn.
 * Cần các alias `s` (shipment), `ol` (internal_order_line) và `l` (inv.lot).
 */
export const OLIGO_LINE_SEQUENCE_SQL = `
  SELECT q.sequence_id, q.code, q.seq_name, q.base_count, q.mfg_date, q.seq_price, q.pricing_type, q.price_percentage,
         q.raw_sequence, q.normalized_sequence, q.scale_code, q.purification, q.format, q.product_type
    FROM (
    SELECT os.id AS sequence_id,
           os.code,
           os.name AS seq_name,
           os.base_count::int AS base_count,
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
  delete line._oligo_seq_code;
  delete line._oligo_seq_name;
  delete line._oligo_base_count;
  delete line._oligo_seq_price;
  delete line._oligo_pricing_type;
  delete line._oligo_price_pct;
  delete line._oligo_seq_str;
  delete line._oligo_scale;
  delete line._oligo_purification;
  delete line._oligo_format;
  delete line._oligo_product_type;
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
 * Chuẩn hóa ĐVT = 'Ống' và đơn giá 1 trình tự (theo công thức tính giá phần mềm)
 * CHỈ áp dụng cho Phiếu giao hàng Oligo; các hàng hóa khác giữ nguyên.
 */
export async function enrichOligoShipmentLines<T extends { module_key?: string | null; kind?: string | null; lines?: any[] }>(
  tx: Tx,
  shipments: T[],
  defaultModuleKey?: string | null
): Promise<T[]> {
  let cfg: PriceConfig | null = null;

  for (const s of shipments) {
    const lines = Array.isArray(s.lines) ? s.lines : [];
    const isOligo = (s.module_key ?? defaultModuleKey) === "OLIGO" || s.kind === "OLIGO";

    for (const ln of lines) {
      if (!isOligo) {
        stripInternalOligoFields(ln);
        continue;
      }

      // Phiếu giao hàng Oligo: ĐVT luôn là Ống, SL giao là số ống, đơn giá là đơn giá 1 trình tự
      const originalItemName = String(ln.item_name || "");
      ln.unit = "Ống";

      // Hiển thị mã trình tự thay cho mã hàng hóa đơn (PRI-02.100...)
      const seqCode =
        String(ln._oligo_seq_code || "").trim() ||
        String(ln.lot_code || "").replace(/^LOT-/i, "").trim();
      if (seqCode) {
        ln.item_code = seqCode;
        ln.kd_item_code = seqCode;
      }

      // Hiển thị tên trình tự kèm số base thay cho tên mã hàng
      const rawSeqName = String(ln._oligo_seq_name || "").trim();
      const cleanedSeqName = rawSeqName ? cleanOligoSeqName(rawSeqName) : "";
      let baseCount = Number(ln._oligo_base_count ?? 0);
      const parsedFromItemName = !rawSeqName || !(baseCount > 0) ? parseOligoFallbackFromName(originalItemName) : null;
      if (!(baseCount > 0)) {
        const seqCandidate = String(ln._oligo_seq_str || parsedFromItemName?.sequenceStr || "").trim();
        if (seqCandidate) {
          baseCount = seqCandidate.replace(/\[[^\]]*\]/g, "").replace(/[^A-Za-z]/g, "").length;
        }
      }
      if (cleanedSeqName) {
        ln.item_name = baseCount > 0 ? `${cleanedSeqName} (${baseCount} base)` : cleanedSeqName;
      } else if (baseCount > 0) {
        const fallbackLabel = cleanOligoSeqName(String(ln.item_name || ""));
        if (fallbackLabel) {
          ln.item_name = `${fallbackLabel} (${baseCount} base)`;
        }
      }

      const seqId = ln._oligo_seq_id as string | null | undefined;
      const seqPrice = Number(ln._oligo_seq_price ?? 0);
      const pricingType = String(ln._oligo_pricing_type || "auto");
      const pricePct = Number(ln._oligo_price_pct ?? 100);

      if (seqId && (seqPrice > 0 || pricingType === "demo")) {
        ln.transfer_price = seqPrice;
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
          ln.transfer_price = computed;
        }
      }

      stripInternalOligoFields(ln);
    }
  }

  return shipments;
}

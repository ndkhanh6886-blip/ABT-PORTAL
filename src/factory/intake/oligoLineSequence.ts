import type { Tx } from "../core/db";

/**
 * Thông tin trình tự Oligo (mã trình tự, NSX, đơn giá 1 trình tự) cho một dòng phiếu giao Oligo:
 * lấy trong các trình tự của phiếu giao Oligo gắn với shipment, ưu tiên khớp trực tiếp theo lot_id,
 * rồi đến chuỗi base nằm trong mô tả dòng PO, rồi đến tên trình tự; nếu phiếu chỉ có một trình tự thì dùng luôn.
 * Cần các alias `s` (shipment), `ol` (internal_order_line) và `l` (inv.lot).
 */
export const OLIGO_LINE_SEQUENCE_SQL = `
  SELECT q.sequence_id, q.code, q.seq_name, q.base_count, q.tube_count, q.mfg_date,
         q.raw_sequence, q.normalized_sequence, q.scale_code, q.purification, q.format, q.product_type
    FROM (
    SELECT src.sequence_id,
           src.code,
           src.seq_name,
           src.base_count,
           COALESCE(
             src.delivery_tube_count,
             (SELECT pp2.tube_count FROM oligo.post_process pp2
               WHERE pp2.sequence_id = src.sequence_id AND pp2.status <> 'VOID' ORDER BY pp2.id DESC LIMIT 1),
             1
           )::int AS tube_count,
           src.raw_sequence,
           src.normalized_sequence,
           src.scale_code,
           src.purification,
           src.format,
           src.product_type,
           COALESCE(
             (SELECT pp.mfg_date FROM oligo.post_process pp
               WHERE pp.sequence_id = src.sequence_id AND pp.status <> 'VOID' AND pp.mfg_date IS NOT NULL ORDER BY pp.id DESC LIMIT 1),
             (SELECT mpp.mfg_date FROM oligo.oligo_pool pl JOIN oligo.post_process mpp ON mpp.sequence_id = pl.master_sequence_id
               WHERE pl.id = src.pool_id AND mpp.status <> 'VOID' AND mpp.mfg_date IS NOT NULL ORDER BY mpp.id DESC LIMIT 1)
           ) AS mfg_date,
           CASE
             WHEN l.origin_entity_type = 'OLIGO_SEQUENCE' AND l.origin_entity_id = src.sequence_id THEN 5
             WHEN length(src.normalized_sequence) >= 8
                  AND strpos(upper(regexp_replace(concat_ws(' ', ol.kd_item_name, ol.specification, ol.line_notes), '[^A-Za-z]', '', 'g')),
                             upper(regexp_replace(src.normalized_sequence, '[^A-Za-z]', '', 'g'))) > 0 THEN 4
             WHEN strpos(upper(concat_ws(' ', ol.kd_item_name, ol.specification, ol.line_notes)), '[' || upper(src.seq_name) || ']') > 0 THEN 3
             WHEN length(trim(src.seq_name)) >= 3
                  AND strpos(upper(concat_ws(' ', ol.kd_item_name, ol.specification, ol.line_notes)), upper(trim(src.seq_name))) > 0 THEN 2
             WHEN count(*) OVER () = 1 THEN 1
             ELSE 0
           END AS score
      FROM (
        SELECT os.id AS sequence_id,
               os.code,
               os.name AS seq_name,
               os.base_count::int AS base_count,
               di.tube_count AS delivery_tube_count,
               os.raw_sequence,
               os.normalized_sequence,
               os.scale_code,
               os.purification,
               os.format,
               os.product_type,
               os.pool_id
          FROM oligo.delivery d
          JOIN oligo.delivery_item di ON di.delivery_id = d.id
          JOIN oligo.oligo_sequence os ON os.id = di.sequence_id
         WHERE d.shipment_id = s.id
        UNION ALL
        SELECT os.id AS sequence_id,
               os.code,
               os.name AS seq_name,
               os.base_count::int AS base_count,
               NULL::int AS delivery_tube_count,
               os.raw_sequence,
               os.normalized_sequence,
               os.scale_code,
               os.purification,
               os.format,
               os.product_type,
               os.pool_id
          FROM oligo.oligo_order oo
          JOIN oligo.oligo_sequence os ON os.order_id = oo.id
         WHERE oo.internal_order_id = s.order_id
           AND oo.status <> 'CANCELLED'
           AND os.status <> 'CANCELLED'
           AND NOT EXISTS (SELECT 1 FROM oligo.delivery d2 WHERE d2.shipment_id = s.id)
      ) src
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
  delete line._oligo_line_spec;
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

function extractBracketedSeqLabel(...texts: Array<unknown>): string {
  for (const raw of texts) {
    const s = String(raw ?? "");
    const m = s.match(/\[([^\[\]]{1,80})\]/);
    if (m?.[1]?.trim()) return m[1].trim();
    const named = s.match(/(?:Tên\s*trình\s*tự|Primer|Probe)\s*:\s*([^|);,\r\n]{1,80})/i);
    if (named?.[1]?.trim()) return named[1].trim();
  }
  return "";
}

function isGenericOligoSkuTitle(candidateName: string, originalItemName: string): boolean {
  const c = candidateName.trim().toUpperCase();
  if (!c) return true;
  const full = originalItemName.trim().toUpperCase();
  const baseTitle = originalItemName.replace(/\s*\(.*$/, "").trim().toUpperCase();
  return c === full || (Boolean(baseTitle) && c === baseTitle);
}

function isSharedOligoAddonSku(skuCode: string, itemName: string): boolean {
  const c = String(skuCode || "").trim().toUpperCase();
  if (/^(?:PUR|PRE)-\d+/i.test(c)) return true;
  return /\b(?:đông\s*khô|lyophil|tinh\s*sạch\s*(?:opc|cartridge|hplc|page|desalt))\b/i.test(itemName);
}

/**
 * Chuẩn hóa 2 chế độ Phiếu giao hàng CHỈ áp dụng cho Oligo (các hàng hóa khác giữ nguyên):
 * 1. `lines` (mặc định — Giao theo trình tự): gộp theo từng trình tự, không lặp nếu 1 trình tự gồm nhiều mã hàng;
 *    Tên = `<Tên trình tự> (<số base> base)`, ĐVT = `Ống`, SL = số ống, Thành tiền = tổng đúng Thành tiền chuyển giao PO
 *    của các dòng mã hàng thuộc trình tự đó (Đơn giá/Ống = Thành tiền trình tự / Số ống), đảm bảo Tổng tiền 2 chế độ khớp tuyệt đối.
 * 2. `item_lines` (Giao theo mã đặt hàng): giữ từng dòng mã hàng PO, ĐVT giữ theo mã hàng (`Base`, `Chuỗi`, `Ống`...),
 *    nếu mã hàng tính theo `Base` mà SL đang ghi theo ống thì quy đổi về số base để nhân đúng đơn giá/base trên PO.
 */
export async function enrichOligoShipmentLines<
  T extends { module_key?: string | null; kind?: string | null; lines?: any[]; item_lines?: any[] }
>(
  tx: Tx,
  shipments: T[],
  defaultModuleKey?: string | null
): Promise<T[]> {
  // Trình tự thực giao trên phiếu: phiếu theo trình tự phải liệt kê đủ, kể cả khi đơn chỉ có một dòng chung "OLIGO"
  const deliveredByShipment = new Map<string, any[]>();
  const shipmentIds = shipments.map((s) => String((s as any).id ?? "")).filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (shipmentIds.length) {
    const delivered = (
      await tx.query(
        `SELECT d.shipment_id, os.id, os.code, os.name, os.base_count::int AS base_count, di.tube_count,
                COALESCE(os.normalized_sequence, os.raw_sequence) AS seq_str, os.product_type,
                COALESCE(
                  (SELECT pp.mfg_date FROM oligo.post_process pp
                    WHERE pp.sequence_id = os.id AND pp.status <> 'VOID' AND pp.mfg_date IS NOT NULL ORDER BY pp.id DESC LIMIT 1),
                  (SELECT mpp.mfg_date FROM oligo.oligo_pool pl JOIN oligo.post_process mpp ON mpp.sequence_id = pl.master_sequence_id
                    WHERE pl.id = os.pool_id AND mpp.status <> 'VOID' AND mpp.mfg_date IS NOT NULL ORDER BY mpp.id DESC LIMIT 1)
                )::text AS mfg_date
           FROM oligo.delivery d
           JOIN oligo.delivery_item di ON di.delivery_id = d.id
           JOIN oligo.oligo_sequence os ON os.id = di.sequence_id
          WHERE d.shipment_id = ANY($1::uuid[])
          ORDER BY os.line_no NULLS LAST, os.code`,
        [shipmentIds]
      )
    ).rows;
    for (const r of delivered) {
      if (!deliveredByShipment.has(r.shipment_id)) deliveredByShipment.set(r.shipment_id, []);
      deliveredByShipment.get(r.shipment_id)!.push(r);
    }
  }

  for (const s of shipments) {
    const rawLines = Array.isArray(s.lines) ? s.lines : [];
    const isOligo = (s.module_key ?? defaultModuleKey) === "OLIGO" || s.kind === "OLIGO";

    if (!isOligo) {
      for (const ln of rawLines) stripInternalOligoFields(ln);
      continue;
    }

    const itemLines: any[] = [];
    type SeqAccumulator = {
      line: Record<string, any>;
      cleanedSeqName: string;
      baseCount: number;
      tubeQty: number;
      totalAmount: number;
      isAmplicon: boolean;
      rawSeqForDisplay: string;
      seqId: string | null;
    };
    const seqEntries: SeqAccumulator[] = [];
    const seqEntryByKey = new Map<string, SeqAccumulator>();
    let sharedAddonAmount = 0;

    for (const ln of rawLines) {
      const originalItemName = String(ln.item_name || "");
      const originalUnit = String(ln.unit || ln.base_uom || "ĐV");
      const skuCode = String(ln.kd_item_code || ln.item_code || "").trim();
      const rawQty = Number(ln.qty || 0);
      const rawTransferPrice = Number(ln.transfer_price || 0);

      const seqId = (ln._oligo_seq_id as string | null | undefined) || null;
      const rawSeqName = String(ln._oligo_seq_name || "").trim();
      const extraSpec = String(ln._oligo_line_spec || "").trim();
      const bracketLabel = extractBracketedSeqLabel(originalItemName, extraSpec);
      const rawCleaned = rawSeqName ? cleanOligoSeqName(rawSeqName) : "";
      const cleanedSeqName =
        rawCleaned && !isGenericOligoSkuTitle(rawCleaned, originalItemName)
          ? rawCleaned
          : bracketLabel;
      let baseCount = Number(ln._oligo_base_count ?? 0);
      const tubeCountFromDelivery = Number(ln._oligo_tube_count ?? 0);
      const parsedFromItemName =
        !rawSeqName || !(baseCount > 0) ? parseOligoFallbackFromName(`${originalItemName} ${extraSpec}`) : null;
      if (!(baseCount > 0)) {
        const seqCandidate = String(ln._oligo_seq_str || parsedFromItemName?.sequenceStr || "").trim();
        if (seqCandidate) {
          baseCount = seqCandidate.replace(/\[[^\]]*\]/g, "").replace(/[^A-Za-z]/g, "").length;
        }
      }

      // 1) Dòng cho chế độ "Giao theo mã đặt hàng" (giữ mã hàng, ĐVT = Base / ĐVT mã hàng, đơn giá theo PO, kèm tên trình tự)
      const itemQty =
        isBaseUom(originalUnit) && baseCount > 0 && rawQty > 0 && rawQty < baseCount
          ? rawQty * baseCount
          : rawQty;
      const itemAmount = itemQty * rawTransferPrice;
      const itemLine = {
        ...ln,
        item_name: originalItemName,
        sequence_name: cleanedSeqName || null,
        unit: originalUnit,
        qty: itemQty,
        transfer_price: rawTransferPrice,
      };
      stripInternalOligoFields(itemLine);
      itemLines.push(itemLine);

      // 2) Dòng cho chế độ "Giao theo trình tự": cộng dồn đúng Thành tiền PO của mọi dòng mã hàng thuộc cùng trình tự
      const dedupeKey =
        seqId ||
        (bracketLabel ? `lbl:${bracketLabel.toUpperCase()}` : null) ||
        (ln.lot_code ? `lot:${String(ln.lot_code).toUpperCase()}` : null);

      if (!dedupeKey && !parsedFromItemName && isSharedOligoAddonSku(skuCode, originalItemName)) {
        // Phụ phí dịch vụ dùng chung không gắn tên trình tự riêng (VD: PRE-01 Đông khô SL=2 cho cả 2 trình tự)
        sharedAddonAmount += itemAmount;
        continue;
      }

      const prodTypeStr = String(ln._oligo_product_type || "").toUpperCase();
      const rawSeqForDisplay = String(ln._oligo_seq_str || parsedFromItemName?.sequenceStr || "").trim();
      const isAmplicon =
        prodTypeStr === "AMPLICON_LINEAR" ||
        prodTypeStr === "AMPLICON_PLASMID" ||
        /\b(?:amplicon|lineardna|circledna)\b/i.test(`${skuCode} ${originalItemName}`);

      if (dedupeKey && seqEntryByKey.has(dedupeKey)) {
        const existing = seqEntryByKey.get(dedupeKey)!;
        existing.totalAmount += itemAmount;
        if (!(existing.baseCount > 0) && baseCount > 0) existing.baseCount = baseCount;
        if (!existing.cleanedSeqName && cleanedSeqName) existing.cleanedSeqName = cleanedSeqName;
        if (!existing.rawSeqForDisplay && rawSeqForDisplay) existing.rawSeqForDisplay = rawSeqForDisplay;
        if (isAmplicon) existing.isAmplicon = true;
        continue;
      }

      const seqTubeQty =
        tubeCountFromDelivery > 0
          ? tubeCountFromDelivery
          : isBaseUom(originalUnit) && baseCount > 0 && rawQty >= baseCount
            ? Math.max(1, Math.round(rawQty / baseCount))
            : Math.max(1, rawQty || 1);

      const baseLine = { ...ln };
      stripInternalOligoFields(baseLine);
      const entry: SeqAccumulator = {
        line: baseLine,
        cleanedSeqName,
        baseCount,
        tubeQty: seqTubeQty,
        totalAmount: itemAmount,
        isAmplicon,
        rawSeqForDisplay,
        seqId,
      };
      seqEntries.push(entry);
      if (dedupeKey) seqEntryByKey.set(dedupeKey, entry);
    }

    // Bổ sung trình tự đã giao nhưng không khớp dòng đặt nào; chúng thay cho các dòng chung chưa rõ trình tự
    // (tiền của các dòng chung đó chia theo số ống nên tổng tiền không đổi).
    const matchedIds = new Set(seqEntries.map((e) => e.seqId).filter(Boolean));
    const missing = (deliveredByShipment.get(String((s as any).id)) ?? []).filter((q) => !matchedIds.has(q.id));
    if (missing.length) {
      const generic = seqEntries.filter((e) => !e.seqId);
      const genericAmount = generic.reduce((sum, e) => sum + e.totalAmount, 0);
      const kept = seqEntries.filter((e) => e.seqId);
      const missingTubes = missing.reduce((sum, q) => sum + Math.max(1, Number(q.tube_count) || 1), 0);
      seqEntries.splice(
        0,
        seqEntries.length,
        ...kept,
        ...missing.map((q) => {
          const tubes = Math.max(1, Number(q.tube_count) || 1);
          const name = cleanOligoSeqName(q.name);
          return {
            line: { id: q.id, item_name: name, lot_code: q.code, mfg_date: q.mfg_date, expiry_date: null, location_code: null, unit: "Ống" },
            cleanedSeqName: name,
            baseCount: Number(q.base_count) || 0,
            tubeQty: tubes,
            totalAmount: (genericAmount * tubes) / missingTubes,
            isAmplicon: q.product_type === "AMPLICON_LINEAR" || q.product_type === "AMPLICON_PLASMID",
            rawSeqForDisplay: String(q.seq_str || ""),
            seqId: q.id as string,
          };
        })
      );
    }

    // Nếu phiếu có dòng phụ phí dịch vụ dùng chung (PRE-01 / PUR-*) chưa gắn mã trình tự cụ thể,
    // phân bổ theo tỷ lệ số ống vào các trình tự để Tổng tiền 2 chế độ vẫn bằng nhau tuyệt đối
    if (sharedAddonAmount > 0 && seqEntries.length > 0) {
      const totalTubes = seqEntries.reduce((sum, e) => sum + Math.max(1, e.tubeQty), 0);
      for (const e of seqEntries) {
        e.totalAmount += (sharedAddonAmount * Math.max(1, e.tubeQty)) / Math.max(1, totalTubes);
      }
    } else if (sharedAddonAmount > 0 && seqEntries.length === 0) {
      // Fallback an toàn nếu toàn bộ phiếu chỉ xuất riêng dòng dịch vụ không kèm trình tự
      for (const il of itemLines) {
        seqEntries.push({
          line: { ...il },
          cleanedSeqName: "",
          baseCount: 0,
          tubeQty: Math.max(1, Number(il.qty || 1)),
          totalAmount: Number(il.qty || 0) * Number(il.transfer_price || 0),
          isAmplicon: false,
          rawSeqForDisplay: "",
          seqId: null,
        });
      }
    }

    const seqLines = seqEntries.map((e) => {
      const originalItemName = String(e.line.item_name || "");
      let seqDisplayName = originalItemName;
      if (e.cleanedSeqName) {
        seqDisplayName = e.baseCount > 0 ? `${e.cleanedSeqName} (${e.baseCount} base)` : e.cleanedSeqName;
      } else if (e.baseCount > 0) {
        const fallbackLabel = cleanOligoSeqName(originalItemName);
        if (fallbackLabel) {
          seqDisplayName = `${fallbackLabel} (${e.baseCount} base)`;
        }
      }
      const showSeqUnderName = Boolean(e.rawSeqForDisplay) && !e.isAmplicon && !(e.baseCount > 150);
      const unitPricePerTube = e.tubeQty > 0 ? e.totalAmount / e.tubeQty : e.totalAmount;
      return {
        ...e.line,
        item_name: seqDisplayName,
        sequence_5_3: showSeqUnderName ? e.rawSeqForDisplay : null,
        unit: "Ống",
        qty: e.tubeQty,
        transfer_price: unitPricePerTube,
      };
    });

    s.lines = seqLines;
    s.item_lines = itemLines;
  }

  return shipments;
}

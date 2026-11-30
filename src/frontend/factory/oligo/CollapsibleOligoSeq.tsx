"use client";

import React, { useState } from "react";

const ROLE_LABELS: Record<string, string> = {
  PRIMER: "Primer (Mồi)",
  PROBE: "Probe (Đầu dò)",
  AMPLICON_LINEAR: "Amplicon Linear (Mạch thẳng)",
  AMPLICON_PLASMID: "Amplicon Plasmid (Gắn vector)",
};

const PURIF_LABELS: Record<string, string> = {
  DESALT: "Desalt (Khử muối)",
  OPC: "OPC",
  HPLC: "HPLC",
  PAGE: "PAGE",
  PCR_GEL: "Kit PCR / Gel",
  PLASMID_DESALT: "Tách chiết Plasmid + Khử muối",
};

const FORMAT_LABELS: Record<string, string> = {
  LYOPHILIZED: "Đông khô",
  LIQUID: "Dung dịch",
  LIQUID_100UM: "Dung dịch 100 µM",
  LIQUID_10UM: "Dung dịch 10 µM",
};

function countCleanBases(seq: string): number {
  if (!seq) return 0;
  return seq
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\/[^/]*\//g, "")
    .replace(/[^A-Za-z]/g, "").length;
}

export function parseOligoSeqTag(rawInner: string): {
  name: string;
  seq: string;
  role: string;
  scale: string;
  purif: string;
  format: string;
  baseCount: number;
} {
  const parts = String(rawInner || "")
    .split("|")
    .map((p) => p.trim());
  const map: Record<string, string> = {};
  for (const p of parts) {
    const eqIdx = p.indexOf("=");
    if (eqIdx > 0) {
      const k = p.slice(0, eqIdx).trim().toLowerCase();
      const v = p.slice(eqIdx + 1).trim();
      map[k] = v;
    }
  }
  const seq = map.seq || "";
  return {
    name: map.name || "",
    seq,
    role: map.role || "",
    scale: map.scale || "",
    purif: map.purif || "",
    format: map.format || "",
    baseCount: countCleanBases(seq),
  };
}

/**
 * Hiển thị ẩn chi tiết trình tự Oligo trong bảng Đề nghị cấp/mua (PR) & Bảng Điều phối Cung ứng.
 * Mặc định chỉ hiện nút gọn "🧬 Xem chi tiết trình tự (... nt) ▾"; khi click mới mở hộp chi tiết trình tự 5'→3'.
 */
export function CollapsibleOligoSpecBadge({ rawSpec }: { rawSpec: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const parsed = parseOligoSeqTag(rawSpec);

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!parsed.seq) return;
    navigator.clipboard?.writeText(parsed.seq);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="mt-1" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-purple-50 hover:bg-purple-100 dark:bg-purple-950/50 dark:hover:bg-purple-900/60 border border-purple-200 dark:border-purple-800 text-[11px] font-semibold text-purple-800 dark:text-purple-200 transition cursor-pointer"
        title={open ? "Nhấn để ẩn chi tiết trình tự" : "Nhấn để mở xem chi tiết trình tự 5' → 3'"}
      >
        <span>🧬 {open ? "Ẩn chi tiết trình tự" : "Xem chi tiết trình tự"}</span>
        {parsed.baseCount > 0 && (
          <span className="px-1.5 py-0.2 rounded bg-purple-200/70 dark:bg-purple-800/70 font-mono text-[10px] font-bold">
            {parsed.baseCount} nt
          </span>
        )}
        <span className="text-[10px]">{open ? "▴" : "▾"}</span>
      </button>

      {open && (
        <div className="mt-1.5 p-2.5 rounded-xl bg-purple-50/90 dark:bg-purple-950/50 border border-purple-200 dark:border-purple-800 text-[11px] text-purple-950 dark:text-purple-100 max-w-md shadow-xs space-y-1.5">
          {parsed.seq ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-1.5 pb-1 border-b border-purple-200/70 dark:border-purple-800/70">
                <span className="font-bold text-purple-900 dark:text-purple-200">
                  🧬 {parsed.name || "Trình tự Oligo"} ({parsed.baseCount} nt)
                </span>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-purple-200 dark:border-purple-700 text-[10px] font-semibold text-purple-700 dark:text-purple-300 hover:bg-purple-100 cursor-pointer"
                >
                  {copied ? "✓ Đã chép" : "📋 Chép chuỗi"}
                </button>
              </div>
              <div className="flex flex-wrap gap-1 text-[10px]">
                {parsed.role && (
                  <span className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-900/70 border border-purple-200/80 dark:border-purple-800 font-medium">
                    Loại: <b>{ROLE_LABELS[parsed.role] ?? parsed.role}</b>
                  </span>
                )}
                {parsed.scale && (
                  <span className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-900/70 border border-purple-200/80 dark:border-purple-800 font-medium">
                    Scale: <b>{parsed.scale}</b>
                  </span>
                )}
                {parsed.purif && (
                  <span className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-900/70 border border-purple-200/80 dark:border-purple-800 font-medium">
                    Tinh sạch: <b>{PURIF_LABELS[parsed.purif] ?? parsed.purif}</b>
                  </span>
                )}
                {parsed.format && (
                  <span className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-900/70 border border-purple-200/80 dark:border-purple-800 font-medium">
                    Dạng: <b>{FORMAT_LABELS[parsed.format] ?? parsed.format}</b>
                  </span>
                )}
              </div>
              <div>
                <div className="text-[10px] font-semibold text-purple-700 dark:text-purple-300 mb-0.5">
                  Chuỗi 5&apos; → 3&apos;:
                </div>
                <div className="p-1.5 rounded-lg bg-white dark:bg-slate-900 border border-purple-200/80 dark:border-purple-800 font-mono text-[10.5px] break-all leading-relaxed select-all">
                  {parsed.seq}
                </div>
              </div>
            </>
          ) : (
            <div className="font-mono text-[10.5px] break-all">{rawSpec}</div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Ô hiển thị chuỗi trình tự Nucleotide (5' → 3') dạng ẩn mặc định, click để mở xem chi tiết.
 */
export function CollapsibleSequenceText({
  sequence,
  rawSequence,
  baseCount,
  modifications,
  warnings,
}: {
  sequence: string;
  rawSequence?: string | null;
  baseCount?: number | null;
  modifications?: string[] | null;
  warnings?: string[] | null;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const seqStr = sequence || rawSequence || "";
  const ntCount = baseCount && baseCount > 0 ? baseCount : countCleanBases(seqStr);

  if (!seqStr) return <span className="text-slate-400">—</span>;

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard?.writeText(seqStr);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="flex flex-col gap-1" onClick={(e) => e.stopPropagation()}>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-slate-100 hover:bg-sky-50 dark:bg-slate-800 dark:hover:bg-sky-950/60 border border-slate-200 dark:border-slate-700 hover:border-sky-300 text-[11px] font-semibold text-sky-700 dark:text-sky-300 transition cursor-pointer"
          title={open ? "Nhấn để ẩn trình tự" : "Nhấn để xem chi tiết chuỗi trình tự 5' → 3'"}
        >
          <span>🧬 {open ? "Ẩn trình tự" : "Xem trình tự"}</span>
          {ntCount > 0 && (
            <span className="px-1.5 py-0.2 rounded bg-sky-100 dark:bg-sky-900/70 text-sky-800 dark:text-sky-200 font-mono text-[10px] font-bold">
              {ntCount} nt
            </span>
          )}
          <span className="text-[10px]">{open ? "▴" : "▾"}</span>
        </button>
        {modifications && modifications.length > 0 && (
          <span className="text-[11px] text-sky-700 dark:text-sky-400 font-semibold font-sans">
            Mod: {modifications.join(", ")}
          </span>
        )}
      </div>

      {open && (
        <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 text-xs space-y-1 max-w-md">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-sans font-semibold text-slate-500">
              Chuỗi 5&apos; → 3&apos; ({ntCount} nt):
            </span>
            <button
              type="button"
              onClick={handleCopy}
              className="px-2 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10px] font-sans font-semibold text-sky-700 dark:text-sky-300 hover:bg-sky-50 cursor-pointer"
            >
              {copied ? "✓ Đã chép" : "📋 Chép chuỗi"}
            </button>
          </div>
          <div className="font-mono text-[11px] text-slate-800 dark:text-slate-100 break-all leading-relaxed select-all">
            {seqStr}
          </div>
          {rawSequence && rawSequence !== sequence && (
            <div className="font-sans text-[10.5px] text-slate-400 break-all">
              Nhập gốc: <span className="font-mono">{rawSequence}</span>
            </div>
          )}
        </div>
      )}

      {warnings?.map((w, i) => (
        <div key={i} className="font-sans text-[11px] text-amber-700 dark:text-amber-400">
          ⚠ {w}
        </div>
      ))}
    </div>
  );
}

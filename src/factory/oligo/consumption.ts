import type { Token } from "./analyzer";

/**
 * Expected reagent consumption of a synthesis batch, with the former OligoFlow model:
 *  - every coupling (each token of each sequence) uses PER_CYCLE quantities of the ancillary reagents;
 *  - a base coupling uses its amidite (dA dC dG dT, or rA rC rG rU for RNA); degenerate bases share
 *    the quantity equally between their bases;
 *  - any other token (modification, LNA, 2'-OMe, 2'-F, 5mC, inosine) uses its own rule if one exists
 *    with that code, otherwise MOD_DEFAULT; a dye that is not the last token uses the ALKYL amidite.
 */

export interface ReagentRule {
  role: string;
  name: string;
  basis: "PER_CYCLE" | "PER_COUPLING" | "PER_MOD";
  qty: number;
  uom: string;
  item_id: string | null;
  status: string;
}

export interface SequenceForConsumption {
  code: string;
  molecule_type: "DNA" | "RNA";
  tokens: Token[];
  /** Scale code of the sequence (e.g. 100NMOL, 200NMOL, 500NMOL, 1UMOL). */
  scale_code?: string | null;
  /** Explicit scale multiplier for this sequence if provided. */
  scale_factor?: number | null;
  /** Only cycles from this one on (1 = the 3' token on the column); used to split consumption at a bottle change. */
  fromCycle?: number;
}

export interface ConsumptionEstimateOptions {
  /** Multiplier per scale_code (e.g. { "100NMOL": 1, "200NMOL": 1, "500NMOL": 1.8, "1UMOL": 2.5 }). */
  scaleFactors?: Record<string, number>;
  /** Overall multiplier from the selected synthesis program (default 1.0). */
  programFactor?: number;
  /** Per-role base qty overrides from synthesizer and/or synthesis program (in rule's uom). */
  roleQtyOverrides?: Record<string, number>;
  /** Selected synthesis program name/code (e.g. "Probe MGB") used to auto-select specialized reagents like OXIDATION_MGB. */
  programName?: string | null;
  /** Explicitly force MGB oxidation (OXIDATION_MGB) instead of standard iodine oxidation (OXIDATION). */
  useMgbOxidation?: boolean;
}

export interface ConsumptionLine {
  role: string;
  label: string;
  qty: number; // in `uom`
  uom: string;
  item_id: string | null;
  /** Modification amidites: the item mapped on the modification itself (used when the rule has none). */
  catalog_item_id?: string | null;
}

const DEGENERATE: Record<string, string[]> = {
  A: ["A"], C: ["C"], G: ["G"], T: ["T"], U: ["U"],
  R: ["A", "G"], Y: ["C", "T"], S: ["G", "C"], W: ["A", "T"], K: ["G", "T"], M: ["A", "C"],
  B: ["C", "G", "T"], D: ["A", "G", "T"], H: ["A", "C", "T"], V: ["A", "C", "G"], N: ["A", "C", "G", "T"],
};

export function estimateConsumption(
  sequences: SequenceForConsumption[],
  rules: ReagentRule[],
  amiditeOf: (modificationCode: string) => string | null = () => null,
  options?: ConsumptionEstimateOptions
): ConsumptionLine[] {
  const roleOverrides = options?.roleQtyOverrides ?? {};
  const progFactor =
    options?.programFactor != null && Number.isFinite(Number(options.programFactor)) && Number(options.programFactor) > 0
      ? Number(options.programFactor)
      : 1;
  const scaleFactors = options?.scaleFactors ?? {};

  const effectiveRules = rules.map((r) => {
    const overrideQty = roleOverrides[r.role];
    return overrideQty != null && Number.isFinite(Number(overrideQty)) && Number(overrideQty) >= 0
      ? { ...r, qty: Number(overrideQty) }
      : r;
  });

  const active = new Map(effectiveRules.filter((r) => r.status === "ACTIVE").map((r) => [r.role, r]));
  const totals = new Map<string, ConsumptionLine>();
  const add = (role: string, qty: number, fallback?: ReagentRule, modCode?: string) => {
    const rule = active.get(role) ?? fallback;
    if (!rule) throw new Error(`Thiếu định mức hóa chất "${role}" trong cấu hình.`);
    const key = rule === fallback && modCode ? `MOD:${modCode}` : role;
    const cur = totals.get(key) ?? {
      role: key,
      label: rule === fallback && modCode ? `${rule.name} — ${modCode}` : rule.name,
      qty: 0,
      uom: rule.uom,
      item_id: rule.item_id,
      catalog_item_id: modCode ? amiditeOf(modCode) : undefined,
    };
    cur.qty += qty;
    totals.set(key, cur);
  };

  const hasMgbRule = active.has("OXIDATION_MGB");
  const isMgbProgram =
    Boolean(options?.useMgbOxidation) || /\bmgb\b|mgb/i.test(String(options?.programName || ""));

  const perCycleBase = effectiveRules.filter(
    (r) =>
      r.status === "ACTIVE" &&
      r.basis === "PER_CYCLE" &&
      Number(r.qty) > 0 &&
      r.role !== "OXIDATION" &&
      r.role !== "OXIDATION_MGB"
  );
  const oxiRule = effectiveRules.find((r) => r.status === "ACTIVE" && r.basis === "PER_CYCLE" && r.role === "OXIDATION" && Number(r.qty) > 0);
  const oxiMgbRule = effectiveRules.find((r) => r.status === "ACTIVE" && r.basis === "PER_CYCLE" && r.role === "OXIDATION_MGB" && Number(r.qty) > 0);

  const modDefault = active.get("MOD_DEFAULT");
  for (const s of sequences) {
    const n = s.tokens.length;
    const from = Math.max(1, s.fromCycle ?? 1);
    const cycles = Math.max(0, n - from + 1);
    if (!cycles) continue;
    const seqScaleFactor =
      s.scale_factor != null && Number.isFinite(Number(s.scale_factor)) && Number(s.scale_factor) > 0
        ? Number(s.scale_factor)
        : s.scale_code && scaleFactors[s.scale_code] != null && Number(scaleFactors[s.scale_code]) > 0
          ? Number(scaleFactors[s.scale_code])
          : 1;
    const mult = seqScaleFactor * progFactor;

    for (const r of perCycleBase) add(r.role, cycles * Number(r.qty) * mult);
    // Per-sequence oxidation selection: MGB sequences (or MGB-only program) use OXIDATION_MGB; normal sequences in a mixed batch still use OXIDATION
    const isMgbSeq =
      isMgbProgram ||
      s.tokens.some((t) => /mgb/i.test(`${t.code || ""} ${t.entry?.code || ""} ${(t as any).raw || ""}`));
    const chosenOxi = isMgbSeq && hasMgbRule && oxiMgbRule ? oxiMgbRule : oxiRule;
    if (chosenOxi) add(chosenOxi.role, cycles * Number(chosenOxi.qty) * mult);
    s.tokens.forEach((t, idx) => {
      if (n - idx < from) return; // synthesis runs 3' → 5': token idx is coupled at cycle n − idx
      const isPlainBase = !t.entry ? true : t.entry.kind === "BASE" && t.entry.code !== "I";
      if (isPlainBase && t.base) {
        const members = DEGENERATE[t.base] ?? [t.base];
        for (const b of members) {
          const role = s.molecule_type === "RNA" ? (b === "T" || b === "U" ? "rU" : `r${b}`) : b === "T" || b === "U" ? "dT" : `d${b}`;
          const rule = active.get(role);
          if (!rule) throw new Error(`Thiếu định mức amidite "${role}" trong cấu hình.`);
          add(role, (Number(rule.qty) * mult) / members.length);
        }
        return;
      }
      const code = t.code;
      if (t.entry?.kind === "DYE" && idx !== s.tokens.length - 1) {
        const alkyl = active.get("ALKYL");
        if (!alkyl) throw new Error('Thiếu định mức "ALKYL" trong cấu hình.');
        add("ALKYL", Number(alkyl.qty) * mult);
        return;
      }
      const own = active.get(code);
      if (own) add(code, Number(own.qty) * mult);
      else {
        if (!modDefault) throw new Error('Thiếu định mức "MOD_DEFAULT" trong cấu hình.');
        add("MOD_DEFAULT", Number(modDefault.qty) * mult, modDefault, code);
      }
    });
  }
  return [...totals.values()].map((l) => ({ ...l, qty: Math.round(l.qty * 1e6) / 1e6 }));
}

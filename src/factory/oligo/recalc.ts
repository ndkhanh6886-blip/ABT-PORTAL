import { writeAudit } from "../core/audit";
import type { AuthzActor } from "../core/authz";
import type { Tx } from "../core/db";
import { analyze, pyRound, SequenceError, type Analysis, type CatalogEntry } from "./analyzer";

const PARAMS = ["mw", "ext_coeff_260", "nmol_per_od", "ug_per_od"] as const;

/**
 * A sequence keeps the MW, ε260 and nmol/OD computed when it was created, and its post-processing record the nmol they
 * gave. After the catalogue entry `code` is corrected (e.g. ε260 of MGB), recomputes every sequence using it that is not
 * delivered yet, so labels, COA and deliveries follow. The measured OD never changes, nor does a QC test already signed.
 * Returns the codes of the sequences changed.
 */
export async function recalcSequencesUsing(tx: Tx, actor: AuthzActor, code: string, catalog: CatalogEntry[], reason: string): Promise<string[]> {
  return recalcSequences(tx, actor, catalog, `${code}: ${reason}`, { code });
}

/**
 * Same, for the sequences `ids` (and the masters of the pools they are in) whatever entry was corrected: called before
 * printing labels, so a tube never leaves with values older than the catalogue.
 */
export async function recalcSequencesForLabels(tx: Tx, actor: AuthzActor, ids: string[], catalog: CatalogEntry[]): Promise<string[]> {
  return recalcSequences(tx, actor, catalog, "Tính lại theo danh mục hiện hành khi in nhãn", { ids });
}

async function recalcSequences(tx: Tx, actor: AuthzActor, catalog: CatalogEntry[], reason: string, only: { code?: string; ids?: string[] }): Promise<string[]> {
  const seqs = (
    await tx.query(
      `SELECT id, code, normalized_sequence, mw::float AS mw, ext_coeff_260::float AS ext_coeff_260, nmol_per_od::float AS nmol_per_od, ug_per_od::float AS ug_per_od
         FROM oligo.oligo_sequence WHERE status NOT IN ('DELIVERED', 'CANCELLED')
          AND ($1::uuid[] IS NULL OR id = ANY($1::uuid[])
               OR id IN (SELECT pl.master_sequence_id FROM oligo.oligo_sequence m JOIN oligo.oligo_pool pl ON pl.id = m.pool_id WHERE m.id = ANY($1::uuid[])))
        ORDER BY id`,
      [only.ids ?? null]
    )
  ).rows;
  const changed: string[] = [];
  for (const s of seqs) {
    let a: Analysis;
    try {
      a = analyze(s.normalized_sequence, catalog);
    } catch (e) {
      if (e instanceof SequenceError) continue; // uses an entry no longer in the catalogue: leave it as recorded
      throw e;
    }
    if (only.code && !a.tokens.some((t) => t.code === only.code)) continue;
    const changes: Record<string, [unknown, unknown]> = {};
    for (const k of PARAMS) if (s[k] !== a[k]) changes[k] = [s[k], a[k]];
    if (!Object.keys(changes).length) {
      // the sequence is right but its measurement may predate it (the sequence was edited after the OD was measured)
      if (await recalcMeasurement(tx, actor, s.id, a, reason, true)) changed.push(s.code);
      continue;
    }
    // locks only the rows really changed; one delivered meanwhile keeps the values it left with
    const upd = await tx.query(
      `UPDATE oligo.oligo_sequence SET mw = $2, ext_coeff_260 = $3, nmol_per_od = $4, ug_per_od = $5, version = version + 1, updated_at = now(), updated_by = $6
        WHERE id = $1 AND status NOT IN ('DELIVERED', 'CANCELLED')`,
      [s.id, a.mw, a.ext_coeff_260, a.nmol_per_od, a.ug_per_od, actor.userId]
    );
    if (!upd.rowCount) continue;
    await writeAudit(tx, actor, { entityType: "oligo_sequence", entityId: s.id, action: "recalc_catalog", changes, reason });
    await recalcMeasurement(tx, actor, s.id, a, reason);
    changed.push(s.code);
  }
  return changed;
}

/** The measured OD × the new nmol/OD and µg/OD, through to the tubes and to the shares of a pooled synthesis. */
async function recalcMeasurement(tx: Tx, actor: AuthzActor, seqId: string, a: Analysis, reason: string, onlyIfStale = false): Promise<boolean> {
  const rec = (await tx.query("SELECT * FROM oligo.post_process WHERE sequence_id = $1 AND status <> 'VOID' AND od_total IS NOT NULL FOR UPDATE", [seqId])).rows[0];
  if (!rec) return false;
  const od = Number(rec.od_total);
  const nmol = pyRound(od * a.nmol_per_od, 2);
  const ug = pyRound(od * a.ug_per_od, 2);
  if (onlyIfStale && rec.nmol != null && Math.abs(Number(rec.nmol) - nmol) <= 0.02) return false;
  const volume = rec.target_conc_um == null ? (rec.resuspend_volume_ul == null ? null : Number(rec.resuspend_volume_ul)) : pyRound((nmol / Number(rec.target_conc_um)) * 1000, 1);
  const tubes = ((rec.tubes_detail ?? []) as { od: number }[]).map((t) => ({
    ...t,
    nmol: pyRound(t.od * a.nmol_per_od, 2),
    ug: pyRound(t.od * a.ug_per_od, 2),
    vol_100um_ul: pyRound(t.od * a.nmol_per_od * 10, 1),
  }));
  await tx.query(
    `UPDATE oligo.post_process SET nmol = $2, ug = $3, resuspend_volume_ul = $4, tubes_detail = $5::jsonb, version = version + 1, updated_at = now(), updated_by = $6 WHERE id = $1`,
    [rec.id, nmol, ug, volume, JSON.stringify(tubes), actor.userId]
  );
  await writeAudit(tx, actor, {
    entityType: "oligo_post_process",
    entityId: rec.id,
    action: "recalc_catalog",
    changes: { nmol: [rec.nmol == null ? null : Number(rec.nmol), nmol], ug: [rec.ug == null ? null : Number(rec.ug), ug] },
    reason,
  });
  const shares = (
    await tx.query(
      `SELECT pa.sequence_id, pa.ratio_pct::float AS ratio_pct FROM oligo.pool_aliquot pa JOIN oligo.oligo_sequence m ON m.id = pa.sequence_id
        WHERE pa.master_post_process_id = $1 AND m.status <> 'DELIVERED'`,
      [rec.id]
    )
  ).rows;
  for (const x of shares) {
    const f = x.ratio_pct / 100;
    await tx.query("UPDATE oligo.pool_aliquot SET nmol = $2, ug = $3, volume_ul = $4 WHERE sequence_id = $1 AND master_post_process_id = $5", [
      x.sequence_id, pyRound(nmol * f, 3), pyRound(ug * f, 3), volume == null ? null : pyRound(volume * f, 2), rec.id,
    ]);
  }
  return true;
}

import type { PoolClient } from "pg";
import { HttpError, query, withTransaction } from "@/backend/db/db";
import { todayVN } from "@/backend/services/dates";
import {
  ACTION_LABELS,
  APP_EXPERIMENT_DDL,
  ExpRuleError,
  allowedActions,
  assertEditable,
  computeStats,
  experimentCode,
  itemsEditable,
  planTransition,
  runsEditable,
  samplesEditable,
  sanitizeHeaderPatch,
  sanitizeItems,
  sanitizeRun,
  sanitizeSamples,
  transitionPatch,
  type ExpAction,
  type ExpActor,
  type ExpStatus,
} from "@/backend/services/appExperiments";

/** Truy cập DB của Thí nghiệm & Đánh giá Phòng App (logic thuần ở `appExperiments.ts`). */

let ensured: Promise<void> | null = null;
export function ensureAppExperimentTables(): Promise<void> {
  if (!ensured) {
    ensured = query(APP_EXPERIMENT_DDL)
      .then(() => undefined)
      .catch((err) => {
        ensured = null;
        throw err;
      });
  }
  return ensured;
}

/** Lỗi quy tắc nghiệp vụ → HttpError để apiErrorResponse trả đúng mã và lời nhắn. */
export function toHttpError(e: unknown): unknown {
  return e instanceof ExpRuleError ? new HttpError(e.status, e.message) : e;
}

const ADVISORY_CODE_LOCK = 74210201;

async function lockExperiment(c: PoolClient, id: number) {
  const row = (await c.query("SELECT * FROM app_experiments WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!row) throw new HttpError(404, "Không tìm thấy hồ sơ thí nghiệm.");
  return row;
}

function checkVersion(row: { version: number }, version: unknown) {
  if (version !== undefined && version !== null && Number(version) !== Number(row.version)) {
    throw new HttpError(409, "Hồ sơ vừa được người khác cập nhật. Tải lại rồi thử lại.");
  }
}

async function logEvent(c: PoolClient, id: number, action: string, actor: string, note?: string | null, from?: string | null, to?: string | null) {
  await c.query(
    "INSERT INTO app_experiment_events (experiment_id, action, from_status, to_status, actor, note) VALUES ($1,$2,$3,$4,$5,$6)",
    [id, action, from ?? null, to ?? null, actor, note ?? null]
  );
}

async function touch(c: PoolClient, id: number, patch: Record<string, unknown> = {}) {
  const keys = Object.keys(patch);
  const sets = keys.map((k, i) => `${k} = $${i + 2}`);
  const vals = keys.map((k) => {
    const v = patch[k];
    return Array.isArray(v) || (v && typeof v === "object" && !(v instanceof Date)) ? JSON.stringify(v) : v;
  });
  await c.query(
    `UPDATE app_experiments SET ${[...sets, "updated_at = now()", "version = version + 1"].join(", ")} WHERE id = $1`,
    [id, ...vals]
  );
}

export type ListFilters = { status?: string; type?: string; q?: string; issueId?: string };

export async function listExperiments(f: ListFilters) {
  await ensureAppExperimentTables();
  const res = await query(
    `SELECT e.id, e.code, e.title, e.exp_type, e.product_name, e.customer_name, e.issue_id, e.owner_name, e.members,
            e.planned_start, e.planned_end, e.status, e.verdict, e.created_by, e.created_at, e.updated_at,
            e.protocol_submitted_at, e.report_submitted_at,
            (SELECT count(*)::int FROM app_experiment_samples s WHERE s.experiment_id = e.id) AS sample_count,
            (SELECT count(*)::int FROM app_experiment_runs r WHERE r.experiment_id = e.id) AS run_count,
            (SELECT count(*)::int FROM app_experiment_runs r WHERE r.experiment_id = e.id AND r.is_valid) AS valid_run_count
       FROM app_experiments e
      WHERE ($1 = '' OR e.status = $1)
        AND ($2 = '' OR e.exp_type = $2)
        AND ($3 = '' OR e.issue_id = $3)
        AND ($4 = '' OR LOWER(e.code || ' ' || e.title || ' ' || COALESCE(e.product_name,'') || ' ' || COALESCE(e.customer_name,'') || ' ' || COALESCE(e.owner_name,'')) LIKE '%' || LOWER($4) || '%')
      ORDER BY e.updated_at DESC
      LIMIT 1000`,
    [f.status || "", f.type || "", f.issueId || "", (f.q || "").slice(0, 200)]
  );
  return res.rows;
}

export async function getExperimentDetail(id: number, actor: Pick<ExpActor, "canEdit" | "canApprove">) {
  await ensureAppExperimentTables();
  const exp = (await query("SELECT * FROM app_experiments WHERE id = $1", [id])).rows[0];
  if (!exp) throw new HttpError(404, "Không tìm thấy hồ sơ thí nghiệm.");
  const [samples, items, runs, events] = await Promise.all([
    query("SELECT * FROM app_experiment_samples WHERE experiment_id = $1 ORDER BY seq", [id]),
    query("SELECT * FROM app_experiment_items WHERE experiment_id = $1 ORDER BY seq", [id]),
    query("SELECT * FROM app_experiment_runs WHERE experiment_id = $1 ORDER BY run_no", [id]),
    query("SELECT * FROM app_experiment_events WHERE experiment_id = $1 ORDER BY at DESC, id DESC", [id]),
  ]);
  const sampleRows = samples.rows.map((s) => ({ ...s, ref_value: s.ref_value === null ? null : Number(s.ref_value) }));
  return {
    experiment: exp,
    samples: sampleRows,
    items: items.rows,
    runs: runs.rows,
    events: events.rows,
    stats: computeStats(sampleRows, runs.rows),
    actions: allowedActions(exp.status as ExpStatus, actor),
  };
}

export async function createExperiment(actor: ExpActor, raw: Record<string, unknown>) {
  if (!actor.canEdit) throw new HttpError(403, "Bạn không có quyền lập thí nghiệm của Phòng App.");
  await ensureAppExperimentTables();
  const patch = sanitizeHeaderPatch({ exp_type: "KIT_CLINICAL", ...raw });
  if (String(patch.title || "").length < 3) throw new HttpError(400, "Nhập tên thí nghiệm (tối thiểu 3 ký tự).");
  return withTransaction(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_CODE_LOCK]);
    const ym = todayVN().slice(2, 7).replace("-", "");
    const prefix = `APP-EXP${ym}-`;
    const last = (await c.query("SELECT code FROM app_experiments WHERE code LIKE $1 ORDER BY code DESC LIMIT 1", [`${prefix}%`])).rows[0];
    const seq = last ? Number(String(last.code).slice(prefix.length)) + 1 : 1;
    const code = experimentCode(ym, seq);
    const cols: Record<string, unknown> = {
      objective: "",
      owner_name: actor.name,
      ...patch,
      code,
      status: "DRAFT",
      created_by: actor.name,
      created_by_username: actor.username,
    };
    delete cols.conclusion;
    delete cols.verdict;
    delete cols.recommendation;
    delete cols.report_attachments;
    const keys = Object.keys(cols);
    const vals = keys.map((k) => (Array.isArray(cols[k]) ? JSON.stringify(cols[k]) : cols[k]));
    const row = (
      await c.query(
        `INSERT INTO app_experiments (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id, code`,
        vals
      )
    ).rows[0];
    await logEvent(c, row.id, "create", actor.name, null, null, "DRAFT");
    return row as { id: number; code: string };
  });
}

export async function updateExperiment(actor: ExpActor, id: number, version: unknown, raw: Record<string, unknown>) {
  if (!actor.canEdit) throw new HttpError(403, "Bạn không có quyền sửa thí nghiệm của Phòng App.");
  const patch = sanitizeHeaderPatch(raw);
  if (Object.keys(patch).length === 0) return;
  if (patch.title !== undefined && String(patch.title).length < 3) throw new HttpError(400, "Tên thí nghiệm tối thiểu 3 ký tự.");
  await withTransaction(async (c) => {
    const row = await lockExperiment(c, id);
    checkVersion(row, version);
    assertEditable(row.status, patch);
    await touch(c, id, patch);
    const section = Object.keys(patch).some((k) => ["conclusion", "verdict", "recommendation", "report_attachments"].includes(k)) ? "kết luận / báo cáo" : "hồ sơ / đề cương";
    await logEvent(c, id, "update", actor.name, `Cập nhật ${section}`);
  });
}

export async function saveSamples(actor: ExpActor, id: number, version: unknown, raw: unknown) {
  if (!actor.canEdit) throw new HttpError(403, "Bạn không có quyền sửa thí nghiệm của Phòng App.");
  const samples = sanitizeSamples(raw);
  await withTransaction(async (c) => {
    const row = await lockExperiment(c, id);
    checkVersion(row, version);
    if (!samplesEditable(row.status)) throw new ExpRuleError(409, "Chỉ sửa danh sách mẫu khi hồ sơ ở Nháp hoặc Đang thực hiện.");
    // mẫu đã có kết quả trong các lần chạy thì không được bỏ khỏi danh sách
    const used = (
      await c.query(
        `SELECT DISTINCT LOWER(x->>'sample_code') AS code, x->>'sample_code' AS label
           FROM app_experiment_runs r, jsonb_array_elements(r.results) x
          WHERE r.experiment_id = $1`,
        [id]
      )
    ).rows as { code: string; label: string }[];
    const keep = new Set(samples.map((s) => s.sample_code.toLowerCase()));
    const removed = used.filter((u) => !keep.has(u.code));
    if (removed.length) {
      throw new ExpRuleError(409, `Mẫu đã có kết quả trong lần chạy, không bỏ được: ${removed.slice(0, 10).map((r) => r.label).join(", ")}.`);
    }
    await c.query("DELETE FROM app_experiment_samples WHERE experiment_id = $1", [id]);
    let seq = 0;
    for (const s of samples) {
      await c.query(
        `INSERT INTO app_experiment_samples (experiment_id, seq, sample_code, sample_type, source, collected_date, ref_result, ref_value, note)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [id, ++seq, s.sample_code, s.sample_type, s.source, s.collected_date, s.ref_result, s.ref_value, s.note]
      );
    }
    await touch(c, id);
    await logEvent(c, id, "samples", actor.name, `Cập nhật danh sách mẫu (${samples.length} mẫu)`);
  });
}

export async function saveItems(actor: ExpActor, id: number, version: unknown, raw: unknown) {
  if (!actor.canEdit) throw new HttpError(403, "Bạn không có quyền sửa thí nghiệm của Phòng App.");
  const items = sanitizeItems(raw);
  await withTransaction(async (c) => {
    const row = await lockExperiment(c, id);
    checkVersion(row, version);
    if (!itemsEditable(row.status)) throw new ExpRuleError(409, "Chỉ sửa kit / thiết bị khi hồ sơ ở Nháp hoặc Đang thực hiện.");
    await c.query("DELETE FROM app_experiment_items WHERE experiment_id = $1", [id]);
    let seq = 0;
    for (const it of items) {
      await c.query(
        "INSERT INTO app_experiment_items (experiment_id, seq, kind, name, lot_or_serial, expiry_date, note) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [id, ++seq, it.kind, it.name, it.lot_or_serial, it.expiry_date, it.note]
      );
    }
    await touch(c, id);
    await logEvent(c, id, "items", actor.name, `Cập nhật kit / thiết bị (${items.length} dòng)`);
  });
}

export async function saveRun(actor: ExpActor, id: number, runId: number | null, raw: unknown) {
  if (!actor.canEdit) throw new HttpError(403, "Bạn không có quyền ghi kết quả thí nghiệm.");
  await withTransaction(async (c) => {
    const row = await lockExperiment(c, id);
    if (!runsEditable(row.status)) throw new ExpRuleError(409, "Chỉ ghi / sửa lần chạy khi đề cương đã duyệt và hồ sơ Đang thực hiện.");
    const codes = (await c.query("SELECT sample_code FROM app_experiment_samples WHERE experiment_id = $1", [id])).rows.map((r) => String(r.sample_code));
    const run = sanitizeRun(raw, codes);
    const vals = [run.run_date, run.operator || actor.name, run.equipment, run.conditions, run.value_label, run.is_valid, run.invalid_reason, JSON.stringify(run.results), run.note, JSON.stringify(run.attachments)];
    if (runId) {
      const res = await c.query(
        `UPDATE app_experiment_runs SET run_date=$3, operator=$4, equipment=$5, conditions=$6, value_label=$7, is_valid=$8, invalid_reason=$9,
                results=$10::jsonb, note=$11, attachments=$12::jsonb, updated_at=now()
          WHERE id=$1 AND experiment_id=$2 RETURNING run_no`,
        [runId, id, ...vals]
      );
      if (!res.rows[0]) throw new HttpError(404, "Không tìm thấy lần chạy.");
      await logEvent(c, id, "run", actor.name, `Sửa lần chạy #${res.rows[0].run_no} (${run.results.length} dòng kết quả${run.is_valid ? "" : ", không hợp lệ"})`);
    } else {
      const next = (await c.query("SELECT COALESCE(MAX(run_no), 0) + 1 AS n FROM app_experiment_runs WHERE experiment_id = $1", [id])).rows[0].n;
      await c.query(
        `INSERT INTO app_experiment_runs (experiment_id, run_no, run_date, operator, equipment, conditions, value_label, is_valid, invalid_reason, results, note, attachments, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12::jsonb,$13)`,
        [id, next, ...vals, actor.name]
      );
      await logEvent(c, id, "run", actor.name, `Thêm lần chạy #${next} (${run.results.length} dòng kết quả${run.is_valid ? "" : ", không hợp lệ"})`);
    }
    await touch(c, id);
  });
}

export async function deleteRun(actor: ExpActor, id: number, runId: number) {
  if (!actor.canEdit) throw new HttpError(403, "Bạn không có quyền xóa lần chạy.");
  await withTransaction(async (c) => {
    const row = await lockExperiment(c, id);
    if (!runsEditable(row.status)) throw new ExpRuleError(409, "Chỉ xóa lần chạy khi hồ sơ Đang thực hiện.");
    const res = await c.query("DELETE FROM app_experiment_runs WHERE id = $1 AND experiment_id = $2 RETURNING run_no", [runId, id]);
    if (!res.rows[0]) throw new HttpError(404, "Không tìm thấy lần chạy.");
    await touch(c, id);
    await logEvent(c, id, "run_delete", actor.name, `Xóa lần chạy #${res.rows[0].run_no}`);
  });
}

export async function transitionExperiment(actor: ExpActor, id: number, version: unknown, action: ExpAction, reason: string | null) {
  return withTransaction(async (c) => {
    const row = await lockExperiment(c, id);
    checkVersion(row, version);
    const counts = (
      await c.query(
        `SELECT (SELECT count(*)::int FROM app_experiment_samples WHERE experiment_id = $1) AS samples,
                (SELECT count(*)::int FROM app_experiment_runs WHERE experiment_id = $1 AND is_valid AND jsonb_array_length(results) > 0) AS runs`,
        [id]
      )
    ).rows[0];
    const to = planTransition({ ...row, sampleCount: counts.samples, validRunsWithResults: counts.runs }, action, actor, reason);
    const cleanReason = reason ? String(reason).trim().slice(0, 2000) : null;
    await touch(c, id, { status: to, ...transitionPatch(action, actor.name, cleanReason, new Date()) });
    await logEvent(c, id, action, actor.name, cleanReason, row.status, to);
    return { id, code: row.code as string, title: row.title as string, from: row.status as ExpStatus, to, owner: row.owner_name as string | null, createdBy: row.created_by as string | null, label: ACTION_LABELS[action] };
  });
}

export async function deleteExperiment(actor: ExpActor, id: number) {
  await withTransaction(async (c) => {
    const row = await lockExperiment(c, id);
    if (row.status !== "DRAFT") throw new ExpRuleError(409, "Chỉ xóa được hồ sơ ở trạng thái Nháp; hồ sơ khác hãy dùng Hủy thí nghiệm.");
    const mine = row.created_by_username === actor.username || row.created_by === actor.name;
    if (!actor.isAdmin && !(mine && actor.canEdit)) throw new HttpError(403, "Chỉ người lập hồ sơ hoặc Quản trị viên được xóa.");
    await c.query("DELETE FROM app_experiments WHERE id = $1", [id]);
  });
}

import fs from "fs";
import { syncLegacySalesData } from "./legacySalesSync";
import { hashPassword, generateTemporaryPassword } from "@/backend/services/passwords";
import { quoteTotalsFromItems } from "@/backend/services/quoteTotals";
import { EMBEDDED_FILE_KEYS, externalizeDataUrls } from "@/backend/services/externalizeDataUrls";
import { employeeCodeVariants, normalizePersonText, personNameKey } from "@/backend/services/utils";
import { APP_EXPERIMENT_DDL } from "@/backend/services/appExperiments";
import path from "path";
import { Pool, PoolClient, types } from "pg";

/*
 * Ngày giờ theo giờ Việt Nam (UTC+7), không phụ thuộc cấu hình múi giờ của máy chủ / CSDL:
 * - Cột DATE trả về đúng chuỗi "YYYY-MM-DD". Trước đây thư viện đổi thành 0 giờ theo giờ máy chủ rồi gửi xuống
 *   trình duyệt dạng UTC ("2026-10-24T17:00Z" cho ngày 25/10) -> hạn chót hiện lùi 1 ngày, và mỗi lần mở ra lưu
 *   lại lùi thêm 1 ngày.
 * - Cột TIMESTAMP (không múi giờ) lưu giờ Việt Nam (phiên làm việc đặt múi giờ Asia/Ho_Chi_Minh bên dưới) và
 *   được đọc đúng là giờ Việt Nam.
 */
const VN_OFFSET = "+07:00";
types.setTypeParser(1082, (v: string) => v); // date
types.setTypeParser(1114, (v: string) => (v ? new Date(`${v.replace(" ", "T")}${VN_OFFSET}`) : (v as any))); // timestamp
import { AsyncLocalStorage } from "async_hooks";

/** Who performs the current request, for the audit log (set by setAuditActor in authz.ts). */
const auditActorStore = new AsyncLocalStorage<{ username: string; fullName: string }>();
export function setAuditActorContext(actor: { username: string; fullName: string }) {
  auditActorStore.enterWith(actor);
}
/** Người đang thực hiện yêu cầu hiện tại (null nếu là tác vụ hệ thống / không đăng nhập). */
export function currentAuditActor(): { username: string; fullName: string } | null {
  return auditActorStore.getStore() || null;
}

// Global database connection pool for ABT Portal (PostgreSQL 18)
// Production: KHÔNG dùng giá trị mặc định cho mật khẩu / tên CSDL. Trước đây mặc định là "12345678" và
// "tbrs_portal" (CSDL của TBRs, sót lại do sao chép mã giữa các dự án): thiếu biến môi trường là ABT ghi nhầm sang CSDL khác.
const IS_PRODUCTION = process.env.NODE_ENV === "production";
for (const envName of ["PGPASSWORD", "PGDATABASE"]) {
  // Bỏ qua lúc "next build" (NEXT_PHASE = phase-production-build): khi build image Docker / build sang thư mục riêng
  // chưa có biến môi trường lúc chạy, cảnh báo ở đây chỉ gây hiểu nhầm. Khi ứng dụng chạy thật vẫn báo.
  if (IS_PRODUCTION && process.env.NEXT_PHASE !== "phase-production-build" && !process.env[envName]) {
    console.error(`❌ CẤU HÌNH: thiếu biến môi trường ${envName} trong .env.local — không thể kết nối đúng cơ sở dữ liệu.`);
  }
}

const pool = new Pool({
  host: process.env.PGHOST || "127.0.0.1",
  port: parseInt(process.env.PGPORT || "5432"),
  user: process.env.PGUSER || "postgres",
  password: process.env.PGPASSWORD || (IS_PRODUCTION ? undefined : "12345678"),
  database: process.env.PGDATABASE || (IS_PRODUCTION ? undefined : "abt_portal"),
  max: 25,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});
// Mọi phiên làm việc dùng giờ Việt Nam: NOW()/CURRENT_TIMESTAMP/CURRENT_DATE đúng giờ, đúng ngày ở Việt Nam
// (trước đây máy chủ CSDL để UTC: thời gian lưu lệch 7 giờ, CURRENT_DATE còn là "hôm qua" trước 7 giờ sáng).
pool.on("connect", (client) => {
  client.query("SET TIME ZONE 'Asia/Ho_Chi_Minh'").catch(() => {});
});

/**
 * Business error carrying an HTTP status. Throw it inside route handlers / transactions;
 * the outer catch maps it with `httpErrorStatus(error)`.
 */
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = "HttpError";
  }
}

/** Map any thrown error to an HTTP status (HttpError -> its status, PG unique/check violations -> 409, else 500). */
export function httpErrorStatus(error: any): number {
  if (error instanceof HttpError) return error.status;
  if (error?.code === "23505" || error?.code === "23514") return 409; // unique_violation / check_violation
  if (error?.code === "55P03" || error?.code === "40P01") return 409; // lock_not_available / deadlock_detected
  return 500;
}

export async function withTransaction<T>(
  callback: (client: PoolClient) => Promise<T>,
  opts: { lockTimeoutMs?: number; statementTimeoutMs?: number } = {}
): Promise<T> {
  if (!isPersonnelEnsured) {
    await ensurePersonnelTable();
  }
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN");
    // Fail fast instead of piling up behind a lock (protects the 25-connection pool)
    await client.query(`SET LOCAL lock_timeout = '${Math.max(100, Math.floor(opts.lockTimeoutMs ?? 5000))}ms'`);
    await client.query(`SET LOCAL statement_timeout = '${Math.max(1000, Math.floor(opts.statementTimeoutMs ?? 30000))}ms'`);
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rbErr) {
      broken = rbErr as Error;
      console.error("[withTransaction] ROLLBACK failed, destroying connection:", rbErr);
    }
    throw error; // always surface the ORIGINAL error
  } finally {
    client.release(broken); // destroy the connection if ROLLBACK failed
  }
}

let isPersonnelEnsured = false;
let ensurePromise: Promise<void> | null = null;

const INTEGRITY_MIGRATION_LOCK_KEY = 74210001;

/**
 * Data-integrity migrations from the Deep Code Audit.
 * Serialised across instances with a session-level advisory lock; every step is idempotent
 * and NEVER deletes user data (duplicates are renamed, counters are recomputed).
 */
export async function runIntegrityMigrations() {
  const client = await pool.connect();
  let locked = false;
  try {
    await client.query("SELECT pg_advisory_lock($1)", [INTEGRITY_MIGRATION_LOCK_KEY]);
    locked = true;

    const step = async (name: string, fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (e: any) {
        console.error(`[MIGRATION:${name}] failed:`, e?.message || e);
      }
    };
    const indexExists = async (name: string) =>
      (await client.query("SELECT 1 FROM pg_indexes WHERE indexname = $1", [name])).rows.length > 0;
    const flagDone = async (key: string) =>
      (await client.query("SELECT 1 FROM app_storage WHERE key = $1", [key])).rows.length > 0;
    const setFlag = (key: string) =>
      client.query(
        `INSERT INTO app_storage (key, data, updated_at) VALUES ($1, '{"done": true}'::jsonb, NOW())
         ON CONFLICT (key) DO NOTHING`,
        [key]
      );

    // Báo giá lưu lại tổng tiền CŨ sau khi sửa (máy chủ đọc total_amount cũ còn trên màn hình thay vì tổng vừa tính):
    // tính lại 1 lần tổng tiền / trước VAT / VAT / chiết khấu theo các dòng hàng cho báo giá đang lệch > 1.000đ.
    await step("fix_quote_totals_from_items", async () => {
      if (await flagDone("fix_quote_totals_from_items_v1")) return;
      const rows = (await client.query("SELECT id, quote_code, items, total_amount, tax_rate FROM sales_quotations")).rows;
      let fixed = 0;
      const changed: string[] = [];
      for (const r of rows) {
        let items: any = r.items;
        if (typeof items === "string") { try { items = JSON.parse(items); } catch { items = []; } }
        if (!Array.isArray(items) || items.length === 0) continue;
        const t = quoteTotalsFromItems(items, Number(r.tax_rate) || 8);
        const cur = Number(r.total_amount) || 0;
        if (Math.abs(t.total - cur) <= 1000) continue;
        await client.query(
          "UPDATE sales_quotations SET total_amount = $1, subtotal = $2, tax_amount = $3, discount_amount = $4 WHERE id = $5",
          [t.total, t.subtotal, t.tax, t.discount, r.id]
        );
        fixed++;
        if (changed.length < 40) changed.push(`${r.quote_code}: ${cur} -> ${t.total}`);
      }
      if (fixed > 0) {
        await client.query(
          "INSERT INTO audit_logs (action, module, details, actor_name) VALUES ('SYNC_FIX', 'SALES', $1, 'Hệ thống')",
          [`Tính lại tổng tiền ${fixed} báo giá theo các dòng hàng: ${changed.join("; ")}`.slice(0, 2000)]
        ).catch(() => {});
      }
      await setFlag("fix_quote_totals_from_items_v1");
    });

    // H6: chat DDL moved out of the request path (was executed on every poll / message)
    await step("chat_schema", () =>
      client.query(`
        ALTER TABLE chat_channels ADD COLUMN IF NOT EXISTS members JSONB DEFAULT '[]'::jsonb;
        ALTER TABLE chat_channels ADD COLUMN IF NOT EXISTS pinned_messages JSONB DEFAULT '[]'::jsonb;
        ALTER TABLE chat_channels ADD COLUMN IF NOT EXISTS last_message_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP;
        ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS reply_to JSONB DEFAULT NULL;
        CREATE TABLE IF NOT EXISTS chat_channel_reads (
          channel_id INT NOT NULL REFERENCES chat_channels(id) ON DELETE CASCADE,
          user_name VARCHAR(150) NOT NULL,
          last_read_message_id INT NOT NULL DEFAULT 0,
          last_read_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (channel_id, user_name)
        );
        CREATE INDEX IF NOT EXISTS idx_chat_channel_reads_lookup ON chat_channel_reads(channel_id, user_name);
        UPDATE users SET full_name = 'Quản Trị Viên Hệ Thống' WHERE username = 'admin' AND (full_name IS NULL OR full_name = '');
      `)
    );

    // C1: supplier payment ledger with idempotency key; C4: optimistic locking on PO
    await step("procurement_payments", () =>
      client.query(`
        CREATE TABLE IF NOT EXISTS procurement_payments (
          id SERIAL PRIMARY KEY,
          po_id INTEGER NOT NULL REFERENCES procurement_orders(id) ON DELETE RESTRICT,
          request_id VARCHAR(64) NOT NULL,
          amount NUMERIC(18,2) NOT NULL CHECK (amount > 0),
          method VARCHAR(100),
          reference_doc VARCHAR(150),
          payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
          notes TEXT,
          created_by VARCHAR(150),
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          CONSTRAINT procurement_payments_idem UNIQUE (po_id, request_id)
        );
        CREATE INDEX IF NOT EXISTS idx_procurement_payments_po ON procurement_payments (po_id);
        ALTER TABLE procurement_orders ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 0;
      `)
    );

    // M2/C2: widen code columns (deterministic codes like PNK-<po_code>, TRK-<rma_code>)
    // PR: product_info holds the one-line summary of every item ("CODE: name (spec) - SL: n | ..."), which passes
    // 255 characters from ~5 items -> 'value too long for type character varying(255)' and the PR cannot be sent.
    await step("widen_workflow_text_columns", () =>
      client.query(`
        DO $$
        DECLARE col record;
        BEGIN
          FOR col IN
            SELECT table_name, column_name FROM information_schema.columns
             WHERE table_schema = 'public'
               AND (
                 (table_name = 'workflow_requests' AND column_name IN ('workflow_code', 'workflow_type', 'title', 'requester_name', 'requester_dept', 'assignee_name', 'target_dept', 'customer_name', 'product_info'))
                 OR (table_name = 'company_tasks' AND column_name IN ('task_code', 'title', 'department', 'task_category', 'assignee_name', 'customer_name', 'related_workflow_code', 'created_by', 'created_by_name', 'related_type', 'related_ref'))
                 OR (table_name = 'workflow_templates' AND column_name IN ('code', 'name', 'source_dept', 'target_dept', 'created_by'))
               )
               AND data_type = 'character varying'
          LOOP
            EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE TEXT', col.table_name, col.column_name);
          END LOOP;
        END $$;
      `)
    );
    await step("widen_inventory_product_text_columns", () =>
      client.query(`
        DO $$
        DECLARE col record;
        BEGIN
          FOR col IN
            SELECT table_name, column_name FROM information_schema.columns
             WHERE table_schema = 'public'
               AND (
                 (table_name = 'products' AND column_name IN ('name', 'specification', 'manufacturer', 'origin', 'storage_condition', 'category', 'unit'))
                 OR (table_name = 'inventory_items' AND column_name IN ('product_name', 'lot_number', 'warehouse_location', 'shelf_position'))
                 OR (table_name = 'inventory_lots' AND column_name IN ('lot_number', 'warehouse_location'))
                 OR (table_name = 'inventory_transactions' AND column_name IN ('reference_code', 'performed_by', 'warehouse_name'))
                 OR (table_name = 'supplier_products' AND column_name IN ('product_name', 'specification'))
                 OR (table_name = 'product_components' AND column_name IN ('component_name', 'specification'))
                 OR (table_name = 'inventory_reservations' AND column_name IN ('product_name', 'customer_name', 'lot_number'))
                 OR (table_name = 'lot_recalls' AND column_name IN ('product_name', 'lot_number'))
               )
               AND data_type = 'character varying'
          LOOP
            EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE TEXT', col.table_name, col.column_name);
          END LOOP;
        END $$;
      `)
    );
    await step("widen_code_columns", () =>
      client.query(`
        DO $$
        BEGIN
          IF (SELECT character_maximum_length FROM information_schema.columns
               WHERE table_name = 'inventory_transactions' AND column_name = 'transaction_code') < 120 THEN
            ALTER TABLE inventory_transactions ALTER COLUMN transaction_code TYPE VARCHAR(120);
          END IF;
          IF (SELECT character_maximum_length FROM information_schema.columns
               WHERE table_name = 'procurement_orders' AND column_name = 'inbound_transaction_code') < 120 THEN
            ALTER TABLE procurement_orders ALTER COLUMN inbound_transaction_code TYPE VARCHAR(120);
          END IF;
        END $$;
      `)
    );

    // M2/C2/C3: unique document codes. Existing duplicates are RENAMED (never deleted).
    await step("unique_transaction_code", async () => {
      if (await indexExists("inventory_transactions_code_uidx")) return;
      await client.query(`
        UPDATE inventory_transactions t
           SET transaction_code = LEFT(t.transaction_code, 90) || '-DUP-' || t.id
          FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY transaction_code ORDER BY id) AS rn
                  FROM inventory_transactions) d
         WHERE d.id = t.id AND d.rn > 1;
        CREATE UNIQUE INDEX IF NOT EXISTS inventory_transactions_code_uidx ON inventory_transactions (transaction_code);
      `);
    });
    // Mã công việc (TSK-…) và mã phiếu phối hợp (WF…) phải duy nhất: trước đây mã công việc lấy 5–6 số cuối của
    // đồng hồ (lặp lại sau vài phút) và không có ràng buộc nào chặn mã trùng. Bản trùng (nếu có) được đổi tên
    // `-DUP-<id>` (giữ bản cũ nhất), không xóa dữ liệu; sau đó CSDL từ chối mọi mã trùng.
    await step("unique_task_code", async () => {
      if (await indexExists("company_tasks_task_code_uidx")) return;
      await client.query(`
        UPDATE company_tasks t
           SET task_code = LEFT(t.task_code, 30) || '-DUP-' || t.id
          FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY task_code ORDER BY id) AS rn FROM company_tasks WHERE task_code IS NOT NULL) d
         WHERE d.id = t.id AND d.rn > 1;
        CREATE UNIQUE INDEX IF NOT EXISTS company_tasks_task_code_uidx ON company_tasks (task_code);
      `);
    });
    await step("unique_workflow_code", async () => {
      if (await indexExists("workflow_requests_workflow_code_uidx")) return;
      await client.query(`
        UPDATE workflow_requests w
           SET workflow_code = LEFT(w.workflow_code, 30) || '-DUP-' || w.id
          FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY workflow_code ORDER BY id) AS rn FROM workflow_requests WHERE workflow_code IS NOT NULL) d
         WHERE d.id = w.id AND d.rn > 1;
        CREATE UNIQUE INDEX IF NOT EXISTS workflow_requests_workflow_code_uidx ON workflow_requests (workflow_code);
      `);
    });
    await step("unique_rma_code", async () => {
      if (await indexExists("rma_returns_code_uidx")) return;
      await client.query(`
        UPDATE rma_returns r
           SET rma_code = LEFT(r.rma_code, 80) || '-DUP-' || r.id
          FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY rma_code ORDER BY id) AS rn FROM rma_returns) d
         WHERE d.id = r.id AND d.rn > 1;
        CREATE UNIQUE INDEX IF NOT EXISTS rma_returns_code_uidx ON rma_returns (rma_code);
      `);
    });

    // D1: editing a sales order used to INSERT a second row with the same order_code (statuses reset to
    // PENDING/UNPAID, debt counted twice). Merge each group into its oldest row: content (items, totals,
    // customer...) from the newest row = the latest edit, the most advanced statuses across the group.
    // Every merged-away row is copied to sales_orders_duplicates_archive first, then the code is made unique.
    await step("dedupe_sales_orders", async () => {
      if (await indexExists("sales_orders_order_code_uidx")) return;
      const rank = (h: Record<string, number>, v: any) => h[String(v || "").toUpperCase()] ?? 0;
      const DELIVERY: Record<string, number> = { PENDING: 0, PROCESSING: 1, PACKED: 2, READY: 2, SHIPPED: 3, DISPATCHED: 3, DELIVERED: 4 };
      const INVOICE: Record<string, number> = { PENDING_INVOICE: 0, PENDING: 0, PARTIALLY_INVOICED: 1, ISSUED: 2, INVOICED: 2 };
      const PAYMENT: Record<string, number> = { UNPAID: 0, PARTIALLY_PAID: 1, PAID: 2 };
      const pickMax = (rows: any[], col: string, h: Record<string, number>) => {
        if (rows.some(r => String(r[col] || "").toUpperCase() === "CANCELLED")) return "CANCELLED";
        return rows.reduce((best, r) => (rank(h, r[col]) > rank(h, best) ? r[col] : best), rows[0][col]);
      };
      const asArray = (v: any) => (Array.isArray(v) ? v : typeof v === "string" ? (() => { try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch { return []; } })() : []);

      await client.query("BEGIN");
      try {
        await client.query(`CREATE TABLE IF NOT EXISTS sales_orders_duplicates_archive (LIKE sales_orders INCLUDING DEFAULTS)`);
        await client.query(`ALTER TABLE sales_orders_duplicates_archive ADD COLUMN IF NOT EXISTS merged_into_id INTEGER`);
        await client.query(`ALTER TABLE sales_orders_duplicates_archive ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP`);
        const groups = await client.query(
          `SELECT order_code FROM sales_orders GROUP BY order_code HAVING COUNT(*) > 1`
        );
        for (const g of groups.rows) {
          const rows = (await client.query("SELECT * FROM sales_orders WHERE order_code = $1 ORDER BY id ASC FOR UPDATE", [g.order_code])).rows;
          if (rows.length < 2) continue;
          const keep = rows[0];
          const latest = rows[rows.length - 1];
          const slips = new Map<string, any>();
          for (const r of rows) for (const s of asArray(r.invoiced_delivery_slips)) slips.set(String(s?.delivery_slip_id ?? JSON.stringify(s)), s);
          await client.query(
            `UPDATE sales_orders SET
               customer_id = COALESCE($2, customer_id), customer_name = $3, sales_rep_name = COALESCE($4, sales_rep_name),
               items = $5::jsonb, total_amount = $6, notes = COALESCE($7, notes),
               delivery_status = $8, payment_status = $9, invoice_status = $10,
               invoice_no = COALESCE(invoice_no, $11), invoice_date = COALESCE(invoice_date, $12),
               invoiced_delivery_slips = $13::jsonb,
               vat_requested = $14, vat_company_name = COALESCE($15, vat_company_name), vat_tax_code = COALESCE($16, vat_tax_code),
               vat_address = COALESCE($17, vat_address), vat_email = COALESCE($18, vat_email),
               shipping_method = COALESCE($19, shipping_method), tracking_code = COALESCE($20, tracking_code),
               is_credit_blocked = $21, price_approval_status = $22, has_zero_price_items = $23
             WHERE id = $1`,
            [
              keep.id, latest.customer_id, latest.customer_name, latest.sales_rep_name,
              JSON.stringify(asArray(latest.items)), latest.total_amount, latest.notes,
              pickMax(rows, "delivery_status", DELIVERY), pickMax(rows, "payment_status", PAYMENT), pickMax(rows, "invoice_status", INVOICE),
              rows.map(r => r.invoice_no).find(Boolean) || null, rows.map(r => r.invoice_date).find(Boolean) || null,
              JSON.stringify(Array.from(slips.values())),
              rows.some(r => r.vat_requested), latest.vat_company_name, latest.vat_tax_code, latest.vat_address, latest.vat_email,
              latest.shipping_method, latest.tracking_code,
              rows.some(r => r.is_credit_blocked) && !rows.some(r => r.credit_override_at),
              rows.some(r => r.price_approval_status === "PENDING_APPROVAL") && latest.price_approval_status !== "APPROVED" ? "PENDING_APPROVAL" : (latest.price_approval_status || keep.price_approval_status),
              Boolean(latest.has_zero_price_items)
            ]
          );
          const dupIds = rows.slice(1).map(r => r.id);
          await client.query(
            `INSERT INTO sales_orders_duplicates_archive SELECT s.*, $2::int AS merged_into_id, CURRENT_TIMESTAMP AS archived_at FROM sales_orders s WHERE s.id = ANY($1::int[])`,
            [dupIds, keep.id]
          );
          await client.query("DELETE FROM sales_orders WHERE id = ANY($1::int[])", [dupIds]);
        }
        await client.query("CREATE UNIQUE INDEX IF NOT EXISTS sales_orders_order_code_uidx ON sales_orders (order_code)");
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw e;
      }
    });

    // S1: login protection (lockout after repeated failures), forced change of default passwords and
    // server-side session revocation (session_version is embedded in the session cookie)
    await step("user_security_columns", () =>
      client.query(`
        ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_login_count INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;
      `)
    );
    // Zalo account linking by one-time code generated in the portal (no more self-linking by phone / employee code)
    await step("zalo_link_code_columns", () =>
      client.query(`
        ALTER TABLE zalo_user_bindings ADD COLUMN IF NOT EXISTS link_code_hash VARCHAR(100);
        ALTER TABLE zalo_user_bindings ADD COLUMN IF NOT EXISTS link_code_expires TIMESTAMPTZ;
      `)
    );

    // D3: approval decisions of sales order requests are recorded server-side (who / when / why)
    await step("sales_order_approval_columns", () =>
      client.query(`
        ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20);
        ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS approved_by VARCHAR(150);
        ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS approved_at TIMESTAMP WITHOUT TIME ZONE;
        ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS approval_note TEXT;
        -- owner (sales rep id) and PR / procurement links are stored with the order so the database copy
        -- is complete on its own (they used to live only in the app_storage copy and got lost on reload)
        ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS sales_rep_id VARCHAR(50);
        ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS pr_code VARCHAR(100);
        ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS procure_status VARCHAR(50);
        ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS procure_order_code VARCHAR(100);
        ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS fulfillment_source VARCHAR(50);
        -- delivery confirmation (isDelivered / deliveredAt) is kept here; the credit term starts at the delivery date
        ALTER TABLE sales_delivery_slips ADD COLUMN IF NOT EXISTS extra_data JSONB DEFAULT '{}'::jsonb;
      `)
    );

    // D2: duplicate quotation codes (rows of the same quote): keep the newest content in the oldest row.
    await step("dedupe_sales_quotations", async () => {
      if (await indexExists("idx_sales_quotations_quote_code")) return;
      await client.query("BEGIN");
      try {
        await client.query(`CREATE TABLE IF NOT EXISTS sales_quotations_duplicates_archive (LIKE sales_quotations INCLUDING DEFAULTS)`);
        await client.query(`ALTER TABLE sales_quotations_duplicates_archive ADD COLUMN IF NOT EXISTS extra_data JSONB`);
        await client.query(`ALTER TABLE sales_quotations ADD COLUMN IF NOT EXISTS extra_data JSONB DEFAULT '{}'::jsonb`);
        await client.query(`ALTER TABLE sales_quotations_duplicates_archive ADD COLUMN IF NOT EXISTS merged_into_id INTEGER`);
        const groups = await client.query(`SELECT quote_code FROM sales_quotations GROUP BY quote_code HAVING COUNT(*) > 1`);
        for (const g of groups.rows) {
          const rows = (await client.query("SELECT * FROM sales_quotations WHERE quote_code = $1 ORDER BY id ASC FOR UPDATE", [g.quote_code])).rows;
          if (rows.length < 2) continue;
          const keep = rows[0];
          const latest = rows[rows.length - 1];
          await client.query(
            `UPDATE sales_quotations SET customer_id = $2, customer_name = $3, sales_rep_name = $4, date = $5, valid_until = $6,
               items = $7::jsonb, subtotal = $8, discount_rate = $9, discount_amount = $10, tax_rate = $11, tax_amount = $12,
               total_amount = $13, status = $14, terms = $15
             WHERE id = $1`,
            [keep.id, latest.customer_id, latest.customer_name, latest.sales_rep_name, latest.date, latest.valid_until,
             typeof latest.items === "string" ? latest.items : JSON.stringify(latest.items || []), latest.subtotal, latest.discount_rate,
             latest.discount_amount, latest.tax_rate, latest.tax_amount, latest.total_amount, latest.status, latest.terms]
          );
          const dupIds = rows.slice(1).map(r => r.id);
          await client.query(
            `INSERT INTO sales_quotations_duplicates_archive (id, quote_code, customer_id, customer_name, sales_rep_name, date, valid_until, items, subtotal, discount_rate, discount_amount, tax_rate, tax_amount, total_amount, status, terms, created_at, extra_data, merged_into_id)
             SELECT id, quote_code, customer_id, customer_name, sales_rep_name, date, valid_until, items, subtotal, discount_rate, discount_amount, tax_rate, tax_amount, total_amount, status, terms, created_at, extra_data, $2::int
               FROM sales_quotations WHERE id = ANY($1::int[])`,
            [dupIds, keep.id]
          );
          await client.query("DELETE FROM sales_quotations WHERE id = ANY($1::int[])", [dupIds]);
        }
        await client.query("CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_quotations_quote_code ON sales_quotations (quote_code)");
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw e;
      }
    });

    // D2b: ensure sales_contracts has extra_data JSONB, unique index on contract_code, and syncs with app_storage.sales_contracts
    // Tệp nhúng base64 trong đơn hàng, phiếu giao, báo giá, hồ sơ Pháp lý -> tệp trong uploads/, dữ liệu chỉ giữ đường dẫn.
    // Chỉ đụng tới dòng còn chuỗi base64; bản gốc được lưu vào backups/ trước khi đổi.
    await step("externalize_embedded_files", async () => {
      const keys = Array.from(EMBEDDED_FILE_KEYS);
      const cand = await client.query(
        "SELECT key FROM app_storage WHERE key = ANY($1::text[]) AND position(';base64,' in data::text) > 0",
        [keys]
      );
      for (const { key } of cand.rows) {
        await client.query("BEGIN");
        try {
          const row = (await client.query("SELECT data FROM app_storage WHERE key = $1 FOR UPDATE", [key])).rows[0];
          if (!row) { await client.query("COMMIT"); continue; }
          const { value, count } = externalizeDataUrls(row.data);
          if (count === 0) { await client.query("COMMIT"); continue; }
          const backupDir = path.join(process.cwd(), "backups");
          fs.mkdirSync(backupDir, { recursive: true });
          const stamp = new Date().toISOString().replace(/[:.]/g, "-");
          fs.writeFileSync(path.join(backupDir, `embedded_${key}_${stamp}.json`), JSON.stringify(row.data));
          await client.query(
            "UPDATE app_storage SET data = $2::jsonb, version = COALESCE(version, 1) + 1, updated_at = NOW() WHERE key = $1",
            [key, JSON.stringify(value)]
          );
          await client.query("COMMIT");
          console.log(`[MIGRATION:externalize_embedded_files] ${key}: ${count} embedded file(s) moved to uploads/`);
        } catch (e) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw e;
        }
      }
    });

    await step("dedupe_and_sync_sales_contracts", async () => {
      await client.query("ALTER TABLE sales_contracts ADD COLUMN IF NOT EXISTS extra_data JSONB DEFAULT '{}'::jsonb");
      // extra_data must never hold a nested copy of itself: each save used to wrap the previous copy one level
      // deeper until a contract reached several MB. The trigger strips the nested key on every write, whatever the path.
      await client.query(`
        CREATE OR REPLACE FUNCTION strip_contract_nested_extra() RETURNS trigger AS $f$
        BEGIN
          IF NEW.extra_data IS NOT NULL AND jsonb_typeof(NEW.extra_data) = 'object' AND NEW.extra_data ? 'extra_data' THEN
            NEW.extra_data := NEW.extra_data - 'extra_data';
          END IF;
          RETURN NEW;
        END
        $f$ LANGUAGE plpgsql;
        DROP TRIGGER IF EXISTS trg_strip_contract_nested_extra ON sales_contracts;
        CREATE TRIGGER trg_strip_contract_nested_extra BEFORE INSERT OR UPDATE ON sales_contracts
          FOR EACH ROW EXECUTE FUNCTION strip_contract_nested_extra();
      `);
      await client.query("UPDATE sales_contracts SET extra_data = extra_data - 'extra_data' WHERE extra_data ? 'extra_data'");
      if (!(await indexExists("sales_contracts_contract_code_uidx")) && !(await indexExists("sales_contracts_contract_code_key"))) {
        await client.query("BEGIN");
        try {
          const groups = await client.query("SELECT contract_code FROM sales_contracts GROUP BY contract_code HAVING COUNT(*) > 1");
          for (const g of groups.rows) {
            const rows = (await client.query("SELECT * FROM sales_contracts WHERE contract_code = $1 ORDER BY id ASC FOR UPDATE", [g.contract_code])).rows;
            if (rows.length < 2) continue;
            const keep = rows[0];
            const latest = rows[rows.length - 1];
            await client.query(
              `UPDATE sales_contracts SET customer_id = COALESCE($2, customer_id), customer_name = COALESCE($3, customer_name),
                 sales_rep_name = COALESCE($4, sales_rep_name), title = COALESCE($5, title), sign_date = COALESCE($6, sign_date),
                 valid_until = COALESCE($7, valid_until), total_value = COALESCE($8, total_value), status = COALESCE($9, status),
                 notes = COALESCE($10, notes), contract_files = COALESCE($11::jsonb, contract_files), items = COALESCE($12::jsonb, items),
                 extra_data = COALESCE(extra_data, '{}'::jsonb) || COALESCE($13::jsonb, '{}'::jsonb)
               WHERE id = $1`,
              [keep.id, latest.customer_id, latest.customer_name, latest.sales_rep_name, latest.title, latest.sign_date,
               latest.valid_until, latest.total_value, latest.status, latest.notes,
               typeof latest.contract_files === "string" ? latest.contract_files : JSON.stringify(latest.contract_files || []),
               typeof latest.items === "string" ? latest.items : JSON.stringify(latest.items || []),
               typeof latest.extra_data === "string" ? latest.extra_data : JSON.stringify(latest.extra_data || {})]
            );
            const dupIds = rows.slice(1).map((r: any) => r.id);
            await client.query("DELETE FROM sales_contracts WHERE id = ANY($1::int[])", [dupIds]);
          }
          await client.query("CREATE UNIQUE INDEX IF NOT EXISTS sales_contracts_contract_code_uidx ON sales_contracts (contract_code)");
          await client.query("COMMIT");
        } catch (e) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw e;
        }
      }
      // Sync any contracts stored in app_storage.sales_contracts into sales_contracts table
      const stRes = await client.query("SELECT key, data FROM app_storage WHERE key IN ('sales_contracts', 'deleted_sales_contracts')");
      const stMap = new Map<string, any>(stRes.rows.map((r: any) => [r.key, r.data]));
      const deletedArr = Array.isArray(stMap.get("deleted_sales_contracts")) ? stMap.get("deleted_sales_contracts") : [];
      const deletedSet = new Set<string>(deletedArr.map((x: any) => String(x || "").trim().toUpperCase()).filter(Boolean));
      const storedContracts = Array.isArray(stMap.get("sales_contracts")) ? stMap.get("sales_contracts") : [];
      for (const sc of storedContracts) {
        const code = String(sc?.contract_code || sc?.id || "").trim();
        if (!code || deletedSet.has(code.toUpperCase())) continue;
        const custName = String(sc?.customerName || sc?.customer_name || sc?.partyBName || "Khách Hàng").trim();
        const repName = String(sc?.salesRepName || sc?.sales_rep_name || "Nhân viên kinh doanh").trim();
        const title = String(sc?.contractTitle || sc?.title || "Hợp đồng mua bán").trim();
        const totalVal = Number(sc?.totalAmount ?? sc?.total_value ?? sc?.contractValue ?? 0) || 0;
        const rawSt = String(sc?.status || "ACTIVE").trim();
        const status = rawSt === "Signed" || rawSt === "ACTIVE" ? "ACTIVE" : (rawSt === "Draft" || rawSt === "DRAFT" ? "DRAFT" : rawSt);
        const notes = String(sc?.notes || (sc?.quotationId ? `Từ báo giá ${sc.quotationId}` : "")).trim();
        const files = Array.isArray(sc?.contract_files) ? sc.contract_files : [];
        const items = Array.isArray(sc?.items) ? sc.items : [];
        await client.query(
          `INSERT INTO sales_contracts (contract_code, customer_name, sales_rep_name, title, total_value, status, notes, contract_files, items, extra_data)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb)
           ON CONFLICT (contract_code) DO UPDATE SET
             extra_data = COALESCE(sales_contracts.extra_data, '{}'::jsonb) || EXCLUDED.extra_data,
             items = CASE WHEN jsonb_array_length(COALESCE(sales_contracts.items, '[]'::jsonb)) = 0 THEN EXCLUDED.items ELSE sales_contracts.items END,
             contract_files = CASE WHEN jsonb_array_length(COALESCE(sales_contracts.contract_files, '[]'::jsonb)) = 0 THEN EXCLUDED.contract_files ELSE sales_contracts.contract_files END`,
          [code, custName, repName, title, totalVal, status, notes, JSON.stringify(files), JSON.stringify(items), JSON.stringify((({ extra_data: _nested, ...flat }: any) => flat)(sc || {}))]
        );
      }
    });

    // H2: multi-lot stock model. inventory_items stays as the per-product aggregate.
    await step("inventory_lots", () =>
      client.query(`
        CREATE TABLE IF NOT EXISTS inventory_lots (
          id SERIAL PRIMARY KEY,
          product_code VARCHAR(100) NOT NULL,
          lot_number VARCHAR(100) NOT NULL DEFAULT 'NO-LOT',
          expiry_date VARCHAR(50),
          warehouse_location VARCHAR(100) NOT NULL DEFAULT 'Kho Trung Tâm',
          quantity_on_hand INTEGER NOT NULL DEFAULT 0 CHECK (quantity_on_hand >= 0),
          is_quarantined BOOLEAN NOT NULL DEFAULT false,
          quarantine_reason TEXT,
          unit_cost NUMERIC DEFAULT 0,
          created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          last_updated TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT inventory_lots_unique UNIQUE (product_code, lot_number, warehouse_location)
        );
        ALTER TABLE inventory_lots ADD COLUMN IF NOT EXISTS unit_cost NUMERIC DEFAULT 0;
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'inventory_items' AND column_name = 'expiry_date' AND data_type = 'date') THEN
            ALTER TABLE inventory_items ALTER COLUMN expiry_date TYPE VARCHAR(50) USING to_char(expiry_date, 'YYYY-MM-DD');
          END IF;
          IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'inventory_lots' AND column_name = 'expiry_date' AND data_type = 'date') THEN
            ALTER TABLE inventory_lots ALTER COLUMN expiry_date TYPE VARCHAR(50) USING to_char(expiry_date, 'YYYY-MM-DD');
          END IF;
        END $$;
        CREATE INDEX IF NOT EXISTS idx_inventory_lots_fefo ON inventory_lots (product_code, expiry_date);
        -- Backfill: one lot per product that has stock but no lot rows yet (idempotent)
        INSERT INTO inventory_lots (product_code, lot_number, expiry_date, warehouse_location, quantity_on_hand, is_quarantined, quarantine_reason)
        SELECT i.product_code,
               COALESCE(NULLIF(TRIM(i.lot_number), ''), 'NO-LOT'),
               i.expiry_date,
               COALESCE(NULLIF(i.warehouse_location, ''), 'Kho Trung Tâm'),
               GREATEST(COALESCE(i.quantity_on_hand, 0), 0),
               COALESCE(i.is_quarantined, false),
               i.quarantine_reason
          FROM inventory_items i
         WHERE COALESCE(i.quantity_on_hand, 0) > 0
           AND NOT EXISTS (SELECT 1 FROM inventory_lots l WHERE l.product_code = i.product_code)
        ON CONFLICT DO NOTHING;
      `)
    );

    // H5: one-time reconciliation of leaked quantity_allocated, then CHECK constraints
    await step("allocation_reconcile", async () => {
      if (await flagDone("integrity_alloc_reconcile_v1")) return;
      await client.query("BEGIN");
      try {
        await client.query(`
          UPDATE inventory_reservations SET status = 'ACTIVE' WHERE status IS NULL;
          UPDATE inventory_items SET quantity_on_hand = 0 WHERE quantity_on_hand IS NULL OR quantity_on_hand < 0;
          UPDATE inventory_items i
             SET quantity_allocated = COALESCE(s.total, 0)
            FROM inventory_items i2
            LEFT JOIN (SELECT product_code, SUM(COALESCE(quantity_reserved, 0))::int AS total
                         FROM inventory_reservations WHERE status = 'ACTIVE' GROUP BY product_code) s
                   ON s.product_code = i2.product_code
           WHERE i.id = i2.id AND COALESCE(i.quantity_allocated, -1) <> COALESCE(s.total, 0);
        `);
        await setFlag("integrity_alloc_reconcile_v1");
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw e;
      }
    });
    // Ngày giao thực tế của đơn (trước đây bị ghi vào invoice_date) + sổ thu tiền khách hàng
    await step("sales_delivery_and_payments", () =>
      client.query(`
        ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS delivered_at DATE;
        ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS amount_paid NUMERIC(15,2) NOT NULL DEFAULT 0;
        CREATE TABLE IF NOT EXISTS sales_payments (
          id SERIAL PRIMARY KEY,
          order_id INTEGER NOT NULL REFERENCES sales_orders(id) ON DELETE RESTRICT,
          order_code VARCHAR(100) NOT NULL,
          amount NUMERIC(15,2) NOT NULL CHECK (amount > 0),
          payment_date DATE NOT NULL,
          method VARCHAR(50),
          reference VARCHAR(150),
          notes TEXT,
          request_id VARCHAR(100),
          created_by VARCHAR(150),
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          CONSTRAINT sales_payments_idem UNIQUE (order_id, request_id)
        );
        CREATE INDEX IF NOT EXISTS idx_sales_payments_order ON sales_payments (order_id);
      `)
    );
    // Góp ý người dùng 10/2026: ghi chú SO, thu tiền theo phiếu giao, phiếu chi NCC (nhiều PO, hủy khoản chi), HĐ đầu vào theo PO
    await step("feedback_2026_10_columns", () =>
      client.query(`
        ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS order_notes TEXT;
        ALTER TABLE sales_payments ADD COLUMN IF NOT EXISTS delivery_slip_code VARCHAR(100);
        CREATE INDEX IF NOT EXISTS idx_sales_payments_slip ON sales_payments (delivery_slip_code);
        ALTER TABLE procurement_payments ADD COLUMN IF NOT EXISTS voucher_code VARCHAR(64);
        ALTER TABLE procurement_payments ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ;
        ALTER TABLE procurement_payments ADD COLUMN IF NOT EXISTS voided_by VARCHAR(150);
        ALTER TABLE procurement_payments ADD COLUMN IF NOT EXISTS void_reason TEXT;
        CREATE INDEX IF NOT EXISTS idx_procurement_payments_voucher ON procurement_payments (voucher_code);
        ALTER TABLE procurement_orders ADD COLUMN IF NOT EXISTS supplier_invoices JSONB NOT NULL DEFAULT '[]'::jsonb;
      `)
    );
    // Hủy khoản thu ghi nhầm (giữ lịch sử, không xóa)
    await step("sales_payments_void_columns", () =>
      client.query(`
        ALTER TABLE sales_payments ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ;
        ALTER TABLE sales_payments ADD COLUMN IF NOT EXISTS voided_by VARCHAR(150);
        ALTER TABLE sales_payments ADD COLUMN IF NOT EXISTS void_reason TEXT;
      `)
    );
    // Số HĐ đầu vào trước đây chỉ nằm trong ghi chú phiếu nhập ("HĐ/Tờ khai: ..."): chép sang PO một lần
    await step("backfill_po_supplier_invoices", async () => {
      if (await flagDone("migration_backfill_po_supplier_invoices")) return;
      const tx = (await client.query(
        `SELECT transaction_code, date, notes FROM inventory_transactions
          WHERE transaction_type = 'INBOUND' AND notes LIKE 'Nhập kho theo PO %' AND notes LIKE '%HĐ/Tờ khai:%'`
      )).rows;
      let n = 0;
      for (const t of tx) {
        const notes = String(t.notes || "");
        const po = notes.match(/^Nhập kho theo PO (\S+)/)?.[1];
        const inv = notes.match(/HĐ\/Tờ khai:\s*(.+?)(?:\s+•|\s+\[req:|$)/)?.[1]?.trim();
        if (!po || !inv) continue;
        const d = t.date ? new Date(t.date) : null;
        const iso = d && !isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : null;
        const r = await client.query(
          `UPDATE procurement_orders
              SET supplier_invoices = COALESCE(supplier_invoices, '[]'::jsonb) || $1::jsonb
            WHERE po_code = $2
              AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(supplier_invoices, '[]'::jsonb)) e WHERE e->>'inbound_code' = $3)`,
          [JSON.stringify([{ invoice_no: inv.slice(0, 100), invoice_date: iso, inbound_code: t.transaction_code }]), po, t.transaction_code]
        );
        n += r.rowCount || 0;
      }
      await setFlag("migration_backfill_po_supplier_invoices");
      console.log(`[MIGRATION:backfill_po_supplier_invoices] ${n} hóa đơn đầu vào đã chép sang PO`);
    });
    // Báo cáo kết quả đã ghi trong công việc của phiếu phối hợp nhưng bên yêu cầu không thấy: chép sang trao đổi của phiếu
    await step("backfill_task_reports_to_workflow", async () => {
      if (await flagDone("migration_task_reports_to_workflow")) return;
      const rows = (await client.query(
        `SELECT t.task_code, t.assignee_name, t.result, t.attachments, w.id AS wf_id, COALESCE(w.comments, '[]'::jsonb) AS comments
           FROM company_tasks t JOIN workflow_requests w ON w.workflow_code = t.related_workflow_code
          WHERE COALESCE(TRIM(t.result), '') <> ''`
      )).rows;
      let n = 0;
      for (const r of rows) {
        const text = String(r.result).trim();
        const comments: any[] = Array.isArray(r.comments) ? r.comments : [];
        if (comments.some((c: any) => String(c?.text || "").trim() === text)) continue;
        const comment = { author: r.assignee_name || "Nhân viên", time: "Báo cáo công việc (trước đây)", text, attachments: Array.isArray(r.attachments) ? r.attachments : [], source: "task", task_code: r.task_code };
        await client.query("UPDATE workflow_requests SET comments = COALESCE(comments, '[]'::jsonb) || $1::jsonb WHERE id = $2", [JSON.stringify([comment]), r.wf_id]);
        n++;
      }
      await setFlag("migration_task_reports_to_workflow");
      console.log(`[MIGRATION:task_reports_to_workflow] ${n} báo cáo công việc đã chép sang phiếu phối hợp`);
    });
    // One-time repair of delivery / invoice status lost by the order-code bug + cancel placeholder POs
    await step("legacy_sales_sync_2026_10", async () => {
      if (await flagDone("migration_legacy_sales_sync_2026_10")) return;
      const rep = await syncLegacySalesData(client);
      await setFlag("migration_legacy_sales_sync_2026_10");
      console.log("[MIGRATION:legacy_sales_sync_2026_10]", Object.fromEntries(Object.entries(rep).map(([k, v]) => [k, (v as any[]).length])));
    });
    // PO goods receipt in several deliveries: received quantity per PO line (index -> qty)
    // Nhật ký chăm sóc khách hàng về kỹ thuật (phòng Application)
    await step("tech_care_logs", () =>
      client.query(`
        CREATE TABLE IF NOT EXISTS tech_care_logs (
          id SERIAL PRIMARY KEY,
          customer_id INT,
          customer_name VARCHAR(255) NOT NULL,
          contact_name VARCHAR(255),
          activity_type VARCHAR(50) NOT NULL,
          activity_date DATE NOT NULL DEFAULT CURRENT_DATE,
          content TEXT NOT NULL,
          satisfaction SMALLINT,
          performed_by VARCHAR(150),
          attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
          next_followup_date DATE,
          next_followup_note TEXT,
          followup_done BOOLEAN NOT NULL DEFAULT FALSE,
          created_by VARCHAR(150),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_tech_care_customer ON tech_care_logs (LOWER(customer_name));
        CREATE INDEX IF NOT EXISTS idx_tech_care_followup ON tech_care_logs (next_followup_date) WHERE followup_done = FALSE;
      `)
    );
    // Khu "Chăm sóc KH & Sự cố" (Khối Kinh doanh): nhật ký chăm sóc dùng chung cho kỹ thuật (APP) và kinh doanh (sale);
    // sự cố ghi rõ nguồn báo (cổng khách hàng / Kinh doanh / Application) và người báo để sale theo dõi khách của mình.
    await step("customer_care_hub", () =>
      client.query(`
        ALTER TABLE tech_care_logs ADD COLUMN IF NOT EXISTS care_kind VARCHAR(10) NOT NULL DEFAULT 'TECH';
        CREATE INDEX IF NOT EXISTS idx_tech_care_kind ON tech_care_logs (care_kind, activity_date DESC);
        ALTER TABLE customer_incidents ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT 'PORTAL';
        ALTER TABLE customer_incidents ADD COLUMN IF NOT EXISTS reported_by VARCHAR(150);
        ALTER TABLE customer_incidents ADD COLUMN IF NOT EXISTS reported_by_dept VARCHAR(150);
        ALTER TABLE customer_incidents ADD COLUMN IF NOT EXISTS customer_id INT;
      `)
    );
    // Thí nghiệm & Đánh giá Phòng Application: hồ sơ, mẫu, kit / thiết bị, lần chạy, lịch sử duyệt
    await step("app_experiments", () => client.query(APP_EXPERIMENT_DDL));
    // Danh mục hàng thương mại: mỗi mặt hàng một dòng (thay khối JSON app_storage.sales_commercial_products).
    // Chuyển dữ liệu một lần; khối cũ giữ nguyên làm bản dự phòng.
    await step("catalog_items", async () => {
      await client.query(`
        CREATE TABLE IF NOT EXISTS catalog_items (
          code TEXT PRIMARY KEY,
          data JSONB NOT NULL,
          sort_order BIGINT NOT NULL DEFAULT 0,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_catalog_items_sort ON catalog_items (sort_order, code);
      `);
      if (await flagDone("migration_catalog_items_v1")) return;
      await client.query(`
        INSERT INTO catalog_items (code, data, sort_order)
        SELECT DISTINCT ON (TRIM(e->>'code')) TRIM(e->>'code'), jsonb_set(e, '{code}', to_jsonb(TRIM(e->>'code'))), t.ord
          FROM app_storage s, jsonb_array_elements(CASE WHEN jsonb_typeof(s.data) = 'array' THEN s.data ELSE '[]'::jsonb END) WITH ORDINALITY AS t(e, ord)
         WHERE s.key = 'sales_commercial_products' AND COALESCE(TRIM(e->>'code'), '') <> ''
         ORDER BY TRIM(e->>'code'), t.ord DESC
        ON CONFLICT (code) DO NOTHING
      `);
      await setFlag("migration_catalog_items_v1");
    });
    // Nhật ký sửa danh mục (ai sửa, lúc nào, giá trị trước / sau) + người sửa cuối của mỗi mặt hàng
    // để chặn trình duyệt giữ bản cũ ghi đè lên thay đổi mới của người khác.
    await step("catalog_item_history", () =>
      client.query(`
        ALTER TABLE catalog_items ADD COLUMN IF NOT EXISTS updated_by VARCHAR(150);
        CREATE TABLE IF NOT EXISTS catalog_item_history (
          id BIGSERIAL PRIMARY KEY,
          code TEXT NOT NULL,
          source VARCHAR(60) NOT NULL DEFAULT 'catalog',
          actor_username VARCHAR(150),
          actor_name VARCHAR(150),
          changes JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_catalog_item_history_code ON catalog_item_history (code, created_at DESC);
      `)
    );
    // NLD615-A / NLD615-A.B / NLD615-C (Tăm bông lấy mẫu): giá bán bị phiếu nhập kho ghi đè về giá lẻ 1.680đ/cái
    // (giá vốn 126.000đ/gói -> biên lợi nhuận âm). Sửa một lần về quy cách 100 cái/gói và giá theo gói.
    await step("fix_nld615_pack_price", async () => {
      if (await flagDone("migration_fix_nld615_pack_price_v1")) return;
      const codes = ["NLD615-A", "NLD615-A.B", "NLD615-C"];
      await client.query(
        `UPDATE catalog_items
            SET data = data || '{"specification":"100 cái/gói","unit":"Gói","price":168000,"priceDealer1":142800,"priceDealer2":134400}'::jsonb,
                updated_at = now(), updated_by = 'system'
          WHERE code = ANY($1::text[]) AND COALESCE(NULLIF(data->>'price', '')::numeric, 0) < 10000`,
        [codes]
      );
      await client.query(
        `UPDATE products SET specification = '100 cái/gói', unit = 'Gói', standard_price = 168000
          WHERE code = ANY($1::text[]) AND COALESCE(standard_price, 0) < 10000`,
        [codes]
      );
      await client.query(
        `INSERT INTO catalog_item_history (code, source, actor_username, actor_name, changes)
         SELECT c, 'data_fix', 'system', 'Hệ Thống', '{"note":"Sửa quy cách 100 cái/gói & giá 168.000đ/gói (bị phiếu nhập ghi đè về 1.680đ)"}'::jsonb
           FROM unnest($1::text[]) AS c`,
        [codes]
      );
      await setFlag("migration_fix_nld615_pack_price_v1");
    });
    // Tên nhà cung cấp ABT bị sai do form nhập kho từng điền sẵn tên mẫu: sửa một lần ở mọi nơi lưu tên NCC
    // (chứng từ nhập kho đã lập giữ nguyên như lúc lập).
    await step("fix_abt_supplier_name", async () => {
      if (await flagDone("migration_fix_abt_supplier_name_v1")) return;
      const wrong = "công ty tnhh thiết bị & hóa chất abt";
      const right = "Công ty TNHH Giải pháp Y Sinh ABT";
      await client.query("UPDATE procurement_suppliers SET name = $2 WHERE LOWER(TRIM(name)) = $1", [wrong, right]);
      await client.query("UPDATE procurement_orders SET supplier_name = $2 WHERE LOWER(TRIM(supplier_name)) = $1", [wrong, right]);
      await client.query("UPDATE products SET manufacturer = $2 WHERE LOWER(TRIM(manufacturer)) = $1", [wrong, right]);
      for (const field of ["supplier", "manufacturer", "brand"]) {
        await client.query(
          `UPDATE catalog_items SET data = jsonb_set(data, ARRAY[$3::text], to_jsonb($2::text)), updated_at = now()
            WHERE LOWER(TRIM(data->>$3)) = $1`,
          [wrong, right, field]
        );
      }
      await setFlag("migration_fix_abt_supplier_name_v1");
    });
    // Thành lập Phòng IT (Khối Kinh doanh): chuyển 4 nhân sự IT / nghiên cứu phần mềm từ KTCN sang IT (chạy một lần)
    await step("it_department_staff", async () => {
      if (await flagDone("migration_it_department_staff_v2")) return;
      const codes = ["NV-ABT-029", "NV-ABT-030", "NV-ABT-031", "NV-ABT-032", "NV-ABT-034"];
      const usernames = [...codes, ...codes.map((c) => c.replace("NV-ABT-", "ABT"))];
      await client.query("UPDATE users SET department = 'IT' WHERE UPPER(username) = ANY($1::text[])", [usernames]);
      await client.query("UPDATE personnel SET department = 'IT' WHERE UPPER(employee_code) = ANY($1::text[])", [codes]);
      await setFlag("migration_it_department_staff_v2");
    });
    // Dữ liệu thời gian cũ được ghi khi CSDL còn dùng múi giờ mặc định của máy chủ (UTC trên máy chủ thật):
    // dời một lần cho đúng giờ Việt Nam. Không dời nếu máy chủ CSDL vốn đã là UTC+7.
    await step("shift_timestamps_to_vn", async () => {
      if (await flagDone("migration_timestamps_vn_v1")) return;
      const tz = (await client.query("SELECT reset_val FROM pg_settings WHERE name = 'TimeZone'")).rows[0]?.reset_val || "UTC";
      const off = await client.query(
        "SELECT EXTRACT(EPOCH FROM ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh') - (now() AT TIME ZONE $1)))::int AS sec",
        [tz]
      );
      const sec = Number(off.rows[0]?.sec || 0);
      // cả bước trong một giao dịch: lỗi giữa chừng thì không bảng nào bị dời (tránh dời hai lần khi chạy lại)
      await client.query("BEGIN");
      try {
      if (sec !== 0) {
        const cols = await client.query(
          `SELECT table_name, column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND data_type = 'timestamp without time zone'`
        );
        for (const r of cols.rows) {
          await client.query(
            `UPDATE "${r.table_name}" SET "${r.column_name}" = "${r.column_name}" + make_interval(secs => $1) WHERE "${r.column_name}" IS NOT NULL`,
            [sec]
          );
        }
        console.log(`🕐 Đã dời dữ liệu thời gian cũ ${sec / 3600} giờ (múi giờ CSDL cũ: ${tz}) sang giờ Việt Nam.`);
      }
      await setFlag("migration_timestamps_vn_v1");
      await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      }
    });
    await step("procurement_partial_receipts", () =>
      client.query(`
        ALTER TABLE procurement_orders ADD COLUMN IF NOT EXISTS received_qty JSONB NOT NULL DEFAULT '{}'::jsonb;
        CREATE INDEX IF NOT EXISTS idx_inventory_transactions_reference ON inventory_transactions (reference_code);
      `)
    );
    // Khóa lạc quan cho đơn bán: mỗi lần lưu tăng row_version, lưu đè lên bản cũ bị từ chối (409)
    await step("sales_orders_row_version", () =>
      client.query(`ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 0`)
    );

    // Chỉ mục cho các cột tra cứu thường xuyên (lọc theo khách hàng, ngày, trạng thái, giữ chỗ)
    await step("hot_column_indexes", () =>
      client.query(`
        CREATE INDEX IF NOT EXISTS idx_sales_orders_customer_id ON sales_orders (customer_id);
        CREATE INDEX IF NOT EXISTS idx_sales_orders_order_date ON sales_orders (order_date DESC);
        CREATE INDEX IF NOT EXISTS idx_sales_orders_delivery_status ON sales_orders (delivery_status);
        CREATE INDEX IF NOT EXISTS idx_sales_quotations_customer_id ON sales_quotations (customer_id);
        CREATE INDEX IF NOT EXISTS idx_sales_contracts_customer_id ON sales_contracts (customer_id);
        CREATE INDEX IF NOT EXISTS idx_sales_payments_order_id ON sales_payments (order_id);
        CREATE INDEX IF NOT EXISTS idx_sales_delivery_slips_order_code ON sales_delivery_slips (order_code);
        CREATE INDEX IF NOT EXISTS idx_inventory_reservations_active ON inventory_reservations (status, product_code, hold_until_date);
        CREATE INDEX IF NOT EXISTS idx_inventory_transactions_date ON inventory_transactions (date DESC);
        CREATE INDEX IF NOT EXISTS idx_workflow_requests_status ON workflow_requests (status);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs (created_at DESC);
      `)
    );

    // H6: các cột / chỉ mục trước đây được ALTER ngay trong request (mỗi lần gọi API, lỗi bị nuốt)
    await step("request_path_columns", () =>
      client.query(`
        ALTER TABLE inventory_lots ADD COLUMN IF NOT EXISTS unit_cost NUMERIC DEFAULT 0;
        ALTER TABLE procurement_suppliers ADD COLUMN IF NOT EXISTS short_name VARCHAR(100);
        ALTER TABLE procurement_orders ADD COLUMN IF NOT EXISTS payment_status VARCHAR(50);
        ALTER TABLE procurement_orders ADD COLUMN IF NOT EXISTS created_by VARCHAR(150);
        ALTER TABLE sales_customers ADD COLUMN IF NOT EXISTS tax_address TEXT;
        ALTER TABLE sales_delivery_slips ADD COLUMN IF NOT EXISTS extra_data JSONB DEFAULT '{}'::jsonb;
        ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS invoice_notes TEXT;
        ALTER TABLE sales_quotations ADD COLUMN IF NOT EXISTS extra_data JSONB DEFAULT '{}'::jsonb;
        ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN DEFAULT FALSE;
        CREATE INDEX IF NOT EXISTS idx_chat_messages_channel_id_id ON chat_messages(channel_id, id DESC);
      `)
    );

    // Công việc Workspace: ghi người tạo (phân quyền sửa / xóa), đối tượng "Liên quan tới" và danh sách Người theo dõi (followers)
    await step("company_tasks_owner_related", () =>
      client.query(`
        ALTER TABLE company_tasks ADD COLUMN IF NOT EXISTS created_by VARCHAR(150);
        ALTER TABLE company_tasks ADD COLUMN IF NOT EXISTS created_by_name VARCHAR(150);
        ALTER TABLE company_tasks ADD COLUMN IF NOT EXISTS related_type VARCHAR(30);
        ALTER TABLE company_tasks ADD COLUMN IF NOT EXISTS related_ref VARCHAR(255);
        ALTER TABLE company_tasks ADD COLUMN IF NOT EXISTS followers JSONB DEFAULT '[]'::jsonb;
      `)
    );

    // Xóa 6 nhà cung cấp mẫu mà bản cũ tự chèn (Meridian, Liferiver, SSI, Rollmed, HiMedia, NEB).
    // Chỉ xóa dòng còn nguyên dữ liệu mẫu (đúng mã + số điện thoại mẫu) và chưa được dùng ở PO hay bảng giá NCC.
    await step("remove_seeded_demo_suppliers", () =>
      client.query(`
        DELETE FROM procurement_suppliers s
         WHERE (s.supplier_code, s.phone) IN (
                 ('NCC-MERIDIAN', '+1-513-271-3700'), ('NCC-LIFERIVER', '+86-21-34680596'), ('NCC-SSI', '+45-4829-9100'),
                 ('NCC-ROLLMED', '+86-512-6586-0000'), ('NCC-HIMEDIA', '+91-22-6147-1919'), ('NCC-NEB', '+1-978-927-5054'))
           AND NOT EXISTS (SELECT 1 FROM procurement_orders o WHERE o.supplier_id = s.id OR LOWER(TRIM(o.supplier_name)) = LOWER(TRIM(s.name)))
           AND NOT EXISTS (SELECT 1 FROM supplier_products sp WHERE sp.supplier_id = s.id)
      `)
    );

    // 7 mã khung Oligo / hàng đặt riêng: bỏ hãng, NCC, giá, thời gian giao do bản cũ đặt sẵn (chỉ khi còn đúng giá trị mẫu),
    // rồi xóa 2 NCC tự sinh từ đó ("Nhà cung cấp tổng hợp Oligo", "Nhà cung cấp chỉ định") nếu chưa dùng ở PO nào.
    await step("strip_oligo_template_demo_data", async () => {
      const seeds: Array<[string, number, number, number, number]> = [
        ["OLIGO-PRIMER", 120000, 180000, 165000, 150000],
        ["OLIGO-PROBE", 950000, 1450000, 1350000, 1250000],
        ["OLIGO-BASE", 5500, 8000, 7500, 7000],
        ["OLIGO-MOD", 450000, 650000, 600000, 550000],
        ["OLIGO-PUR", 200000, 300000, 280000, 260000],
        ["OLIGO-SVC", 80000, 150000, 135000, 120000],
        ["CUSTOM-ORDER", 0, 0, 0, 0],
      ];
      for (const [code, cost, price, d1, d2] of seeds) {
        await client.query(
          `UPDATE catalog_items SET data = data
              || CASE WHEN data->>'brand' IN ('IDT / Macrogen / PhuSa', 'Theo đơn đặt') THEN '{"brand": ""}'::jsonb ELSE '{}'::jsonb END
              || CASE WHEN data->>'supplier' IN ('Nhà cung cấp tổng hợp Oligo', 'Nhà cung cấp chỉ định') THEN '{"supplier": ""}'::jsonb ELSE '{}'::jsonb END
              || CASE WHEN data->>'leadTime' LIKE 'Đặt tổng hợp %' THEN '{"leadTime": ""}'::jsonb ELSE '{}'::jsonb END
              || CASE WHEN COALESCE((data->>'costPrice')::numeric, 0) = $2 AND COALESCE((data->>'price')::numeric, 0) = $3
                       AND COALESCE((data->>'priceDealer1')::numeric, 0) = $4 AND COALESCE((data->>'priceDealer2')::numeric, 0) = $5
                      THEN '{"costPrice": 0, "price": 0, "priceDealer1": 0, "priceDealer2": 0}'::jsonb ELSE '{}'::jsonb END
            WHERE code = $1`,
          [code, cost, price, d1, d2]
        );
      }
      await client.query(
        `UPDATE products SET manufacturer = NULL
          WHERE code IN ('OLIGO-PRIMER', 'OLIGO-PROBE', 'OLIGO-BASE', 'OLIGO-MOD', 'OLIGO-PUR', 'OLIGO-SVC', 'CUSTOM-ORDER')
            AND manufacturer IN ('IDT / Macrogen / PhuSa', 'Theo đơn đặt', 'Nhà cung cấp tổng hợp Oligo', 'Nhà cung cấp chỉ định')`
      );
      await client.query(
        `DELETE FROM procurement_suppliers s
          WHERE s.name IN ('Nhà cung cấp tổng hợp Oligo', 'Nhà cung cấp chỉ định')
            AND s.contact_person = 'Phòng Kinh Doanh / Cung Ứng'
            AND NOT EXISTS (SELECT 1 FROM procurement_orders o WHERE o.supplier_id = s.id OR LOWER(TRIM(o.supplier_name)) = LOWER(TRIM(s.name)))`
      );
    });

    // Tên đăng nhập riêng từ file nhập liệu (cột "Tên đăng nhập") khi khác Mã nhân viên
    await step("users_login_name", () =>
      client.query(`
        ALTER TABLE users ADD COLUMN IF NOT EXISTS login_name VARCHAR(100);
        CREATE UNIQUE INDEX IF NOT EXISTS users_login_name_lower_uidx ON users (LOWER(login_name)) WHERE login_name IS NOT NULL AND login_name <> '';
      `)
    );

    await step("inventory_checks", () =>
      client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_items_allocated_nonneg') THEN
            ALTER TABLE inventory_items ADD CONSTRAINT inventory_items_allocated_nonneg CHECK (quantity_allocated >= 0);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_items_on_hand_nonneg') THEN
            ALTER TABLE inventory_items ADD CONSTRAINT inventory_items_on_hand_nonneg CHECK (quantity_on_hand >= 0);
          END IF;
        END $$;
      `)
    );

    await step("inventory_perf_indexes", () =>
      client.query(`
        CREATE INDEX IF NOT EXISTS idx_product_components_parent ON product_components (parent_product_code);
        CREATE INDEX IF NOT EXISTS idx_inventory_transactions_date_id ON inventory_transactions (date DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_inventory_reservations_status_prod ON inventory_reservations (status, product_code);
      `)
    );

    await step("purge_hardcoded_demo_products_v1", async () => {
      const demoCodes = [
        "LBC-021", "SQH-115", "SQH-115.A", "SQH-115.B", "SQH-116", "SQH-116.A", "SQH-116.B",
        "EXS-021", "EXS-022", "SYS-PCR-96E", "SYS-EXT-32", "BSC-1300IIA2", "CEN-TGL-16M", "NANO-100", "SPEC-NANO-100",
        "OLIGO-PRIMER", "OLIGO-PROBE", "OLIGO-BASE", "OLIGO-MOD", "OLIGO-PUR", "OLIGO-SVC", "CUSTOM-ORDER"
      ];
      await client.query(`DELETE FROM catalog_items WHERE code = ANY($1::text[])`, [demoCodes]);
      await client.query(
        `DELETE FROM inventory_items i
          WHERE i.product_code = ANY($1::text[])
            AND COALESCE(i.quantity_on_hand, 0) = 0
            AND NOT EXISTS (SELECT 1 FROM inventory_lots l WHERE l.product_code = i.product_code AND l.quantity_on_hand > 0)`,
        [demoCodes]
      );
      await client.query(
        `DELETE FROM products p
          WHERE p.code = ANY($1::text[])
            AND NOT EXISTS (SELECT 1 FROM inventory_lots l WHERE l.product_code = p.code AND l.quantity_on_hand > 0)
            AND NOT EXISTS (SELECT 1 FROM inventory_items i WHERE i.product_code = p.code AND COALESCE(i.quantity_on_hand, 0) > 0)`,
        [demoCodes]
      );
    });

    // Dịch vụ sửa chữa (DVSC, DV-*, Dịch vụ...) không có số lượng tồn kho, chỉ phát sinh khi có sửa chữa:
    // xóa các lô/tồn kho ảo (VD: DVSC 999.999 Lần làm vọt giá trị tồn kho lên 183 nghìn tỷ),
    // đồng bộ lại tồn tổng từ inventory_lots và cập nhật phân loại Dịch vụ & Khác.
    await step("heal_service_and_inventory_valuation_v1", async () => {
      await client.query(`
        DELETE FROM inventory_lots l
         USING products p
         WHERE l.product_code = p.code
           AND (
             UPPER(TRIM(l.product_code)) IN ('DVSC', 'OLIGO-SVC')
             OR UPPER(TRIM(l.product_code)) LIKE 'DV-%'
             OR UPPER(TRIM(l.product_code)) LIKE 'SVC-%'
             OR p.name ILIKE 'Dịch vụ%'
             OR p.name ILIKE '%dịch vụ sửa chữa%'
             OR p.category ILIKE '%Dịch vụ%'
           );
        DELETE FROM inventory_lots
         WHERE UPPER(TRIM(product_code)) IN ('DVSC', 'OLIGO-SVC')
            OR UPPER(TRIM(product_code)) LIKE 'DV-%'
            OR UPPER(TRIM(product_code)) LIKE 'SVC-%'
            OR quantity_on_hand >= 999000;
        DELETE FROM inventory_items i
         USING products p
         WHERE i.product_code = p.code
           AND (
             UPPER(TRIM(i.product_code)) IN ('DVSC', 'OLIGO-SVC')
             OR UPPER(TRIM(i.product_code)) LIKE 'DV-%'
             OR UPPER(TRIM(i.product_code)) LIKE 'SVC-%'
             OR p.name ILIKE 'Dịch vụ%'
             OR p.name ILIKE '%dịch vụ sửa chữa%'
             OR p.category ILIKE '%Dịch vụ%'
           );
        DELETE FROM inventory_items
         WHERE UPPER(TRIM(product_code)) IN ('DVSC', 'OLIGO-SVC')
            OR UPPER(TRIM(product_code)) LIKE 'DV-%'
            OR UPPER(TRIM(product_code)) LIKE 'SVC-%'
            OR product_name ILIKE 'Dịch vụ%'
            OR quantity_on_hand >= 999000;
        UPDATE products
           SET category = 'Dịch vụ & Khác',
               min_stock_level = 0
         WHERE UPPER(TRIM(code)) IN ('DVSC', 'OLIGO-SVC')
            OR UPPER(TRIM(code)) LIKE 'DV-%'
            OR UPPER(TRIM(code)) LIKE 'SVC-%'
            OR name ILIKE 'Dịch vụ%'
            OR name ILIKE '%dịch vụ sửa chữa%';
        UPDATE catalog_items
           SET data = jsonb_set(data, '{category}', '"Dịch vụ & Khác"'::jsonb),
               updated_at = now()
         WHERE UPPER(TRIM(code)) IN ('DVSC', 'OLIGO-SVC')
            OR UPPER(TRIM(code)) LIKE 'DV-%'
            OR UPPER(TRIM(code)) LIKE 'SVC-%'
            OR COALESCE(data->>'name', '') ILIKE 'Dịch vụ%'
            OR COALESCE(data->>'name', '') ILIKE '%dịch vụ sửa chữa%';
        UPDATE inventory_items i
           SET quantity_on_hand = COALESCE(s.total_qty, 0)
          FROM inventory_items i2
          LEFT JOIN (
            SELECT product_code, COALESCE(SUM(quantity_on_hand), 0)::int AS total_qty
              FROM inventory_lots
             GROUP BY product_code
          ) s ON s.product_code = i2.product_code
         WHERE i.id = i2.id
           AND COALESCE(i.quantity_on_hand, -1) <> COALESCE(s.total_qty, 0);
      `);
    });

    // Dịch vụ sửa chữa (DVSC, DV-*, SVC-*) mỗi lần phát sinh có đơn giá thực tế khác nhau, không lưu cứng giá cố định trong danh mục
    await step("heal_service_dynamic_pricing_v1", async () => {
      await client.query(`
        UPDATE products
           SET category = 'Dịch vụ & Khác',
               min_stock_level = 0,
               cost_price = 0,
               standard_price = 0
         WHERE UPPER(TRIM(code)) IN ('DVSC', 'OLIGO-SVC')
            OR UPPER(TRIM(code)) LIKE 'DV-%'
            OR UPPER(TRIM(code)) LIKE 'SVC-%'
            OR name ILIKE '%dịch vụ sửa chữa%'
            OR name ILIKE 'Dịch vụ sửa chữa%';
        UPDATE catalog_items
           SET data = data || '{"category":"Dịch vụ & Khác","costPrice":0,"price":0,"priceDealer1":0,"priceDealer2":0,"leadTime":"Theo phát sinh thực tế"}'::jsonb,
               updated_at = now()
         WHERE UPPER(TRIM(code)) IN ('DVSC', 'OLIGO-SVC')
            OR UPPER(TRIM(code)) LIKE 'DV-%'
            OR UPPER(TRIM(code)) LIKE 'SVC-%'
            OR COALESCE(data->>'name', '') ILIKE '%dịch vụ sửa chữa%'
            OR COALESCE(data->>'name', '') ILIKE 'Dịch vụ sửa chữa%';
      `);
    });

    // Đồng bộ trạng thái NO_INVOICE cho các đơn hàng SO mà Sale đã bỏ tích xuất hóa đơn toàn bộ mặt hàng (needsInvoice = false, VD: SO26-DH-1119)
    await step("heal_no_invoice_orders_v1", async () => {
      await client.query(`
        UPDATE sales_orders o
           SET invoice_status = 'NO_INVOICE'
         WHERE COALESCE(TRIM(o.invoice_no), '') = ''
           AND COALESCE(UPPER(TRIM(o.invoice_status)), 'PENDING_INVOICE') NOT IN ('ISSUED', 'INVOICED', 'PARTIALLY_INVOICED', 'NO_INVOICE')
           AND jsonb_typeof(o.items) = 'array'
           AND jsonb_array_length(o.items) > 0
           AND NOT EXISTS (
             SELECT 1
               FROM jsonb_array_elements(o.items) elem
              WHERE COALESCE(elem->>'status', '') <> 'CANCELLED'
                AND COALESCE((elem->>'needsInvoice')::boolean, (elem->>'needs_invoice')::boolean, true) = true
           );
      `);
    });
    // Dọn 7 mã Oligo khung / CUSTOM-ORDER tự tạo trước đây đã thay bằng danh mục 130 mã Oligo chi tiết
    await step("purge_legacy_oligo_template_codes_v2", async () => {
      const legacyCodes = [
        "OLIGO-PRIMER",
        "OLIGO-PROBE",
        "OLIGO-BASE",
        "OLIGO-MOD",
        "OLIGO-PUR",
        "OLIGO-SVC",
        "CUSTOM-ORDER",
      ];
      await client.query(
        `DELETE FROM catalog_items WHERE UPPER(TRIM(code)) = ANY($1::text[])`,
        [legacyCodes]
      );
      // Khối JSON cũ (bản dự phòng của catalog_items) nằm trong app_storage.data
      await client.query(`
        UPDATE app_storage
           SET data = COALESCE(
             (
               SELECT jsonb_agg(elem)
                 FROM jsonb_array_elements(data) elem
                WHERE UPPER(TRIM(COALESCE(elem->>'code', ''))) <> ALL($1::text[])
             ),
             '[]'::jsonb
           ),
           updated_at = now()
         WHERE key = 'sales_commercial_products'
           AND jsonb_typeof(data) = 'array'
           AND EXISTS (
             SELECT 1 FROM jsonb_array_elements(data) e
              WHERE UPPER(TRIM(COALESCE(e->>'code', ''))) = ANY($1::text[])
           )
      `, [legacyCodes]);
      await client.query(
        `DELETE FROM inventory_items
          WHERE UPPER(TRIM(product_code)) = ANY($1::text[])
            AND COALESCE(quantity_on_hand, 0) <= 0
            AND COALESCE(quantity_allocated, 0) <= 0`,
        [legacyCodes]
      );
      // Kết nối migration ở chế độ autocommit: mỗi lệnh tự là một giao dịch (không dùng SAVEPOINT ngoài BEGIN).
      // Mã còn được tham chiếu (khóa ngoại) thì giữ lại.
      for (const code of legacyCodes) {
        await client.query(`DELETE FROM products WHERE UPPER(TRIM(code)) = $1`, [code]).catch(() => {});
      }
      await client.query(`
        UPDATE products SET min_stock_level = 0
         WHERE LOWER(TRIM(COALESCE(category, ''))) = 'oligo'
           AND COALESCE(min_stock_level, 0) <> 0
      `);
    });

    // Chuẩn hóa NFC / khoảng trắng và gộp bản ghi nhân sự-tài khoản trùng lặp (kể cả bản ghi sót sau khi Admin xóa 1 bản ghi)
    await step("normalize_and_dedupe_personnel_v1", async () => {
      if (await flagDone("migration_normalize_dedupe_personnel_v1")) return;

      // 1. Chuẩn hóa NFC & khoảng trắng trên personnel và users
      const rawPersonnel = (
        await client.query(
          "SELECT id, employee_code, full_name, department, position, email, phone, status, created_at FROM personnel ORDER BY id ASC"
        )
      ).rows;
      for (const r of rawPersonnel) {
        const nextCode = normalizePersonText(r.employee_code);
        const nextName = normalizePersonText(r.full_name);
        const nextDept = normalizePersonText(r.department);
        const nextPos = normalizePersonText(r.position);
        const nextEmail = normalizePersonText(r.email).toLowerCase();
        const codeChanged = Boolean(nextCode) && nextCode !== (r.employee_code ?? "");
        const otherChanged =
          nextName !== (r.full_name ?? "") ||
          nextDept !== (r.department ?? "") ||
          nextPos !== (r.position ?? "") ||
          nextEmail !== (r.email ?? "");
        if (codeChanged || otherChanged) {
          // Kết nối migration ở chế độ autocommit: lệnh lỗi (vd. mã chuẩn hóa trùng mã đã có) tự hủy riêng nó,
          // không cần SAVEPOINT (PostgreSQL từ chối SAVEPOINT ngoài BEGIN).
          try {
            await client.query(
              `UPDATE personnel
                  SET employee_code = COALESCE(NULLIF($2, ''), employee_code),
                      full_name = $3,
                      department = $4,
                      position = $5,
                      email = $6
                WHERE id = $1`,
              [r.id, nextCode, nextName || r.full_name, nextDept, nextPos, nextEmail]
            );
          } catch {
            if (otherChanged) {
              await client.query(
                `UPDATE personnel SET full_name = $2, department = $3, position = $4, email = $5 WHERE id = $1`,
                [r.id, nextName || r.full_name, nextDept, nextPos, nextEmail]
              ).catch(() => {});
            }
          }
        }
      }

      const rawUsers = (
        await client.query("SELECT id, username, full_name, department, email, role FROM users ORDER BY id ASC")
      ).rows;
      for (const u of rawUsers) {
        const nextName = normalizePersonText(u.full_name);
        const nextDept = normalizePersonText(u.department);
        const nextEmail = normalizePersonText(u.email).toLowerCase();
        if (
          nextName !== (u.full_name ?? "") ||
          nextDept !== (u.department ?? "") ||
          nextEmail !== (u.email ?? "")
        ) {
          await client.query(
            `UPDATE users SET full_name = $2, department = $3, email = $4 WHERE id = $1`,
            [u.id, nextName || u.full_name, nextDept, nextEmail]
          ).catch(() => {});
        }
      }

      // 2. Xử lý trường hợp Admin đã từng bấm Xóa nhân sự nhưng các bản ghi trùng (hoặc mã khác) vẫn còn sót lại
      const delLogs = (
        await client.query(
          `SELECT id, details, created_at FROM audit_logs
            WHERE module = 'PERSONNEL' AND action = 'DELETE'
            ORDER BY id DESC`
        )
      ).rows;
      const latestDeletedAtByName = new Map<string, number>();
      for (const lg of delLogs) {
        const m = String(lg.details || "").match(/^Xóa hồ sơ nhân sự(?:,\s*tài khoản\s*&\s*liên kết Zalo)?\s+(.+?)\s*\([^)]*\)\s*$/i);
        if (!m) continue;
        const nameKey = personNameKey(m[1]);
        if (!nameKey || nameKey === "admin" || nameKey === "quản trị viên hệ thống" || /^\d+$/.test(nameKey)) continue;
        const ts = lg.created_at ? new Date(lg.created_at).getTime() : 0;
        if (ts > 0 && !latestDeletedAtByName.has(nameKey)) {
          latestDeletedAtByName.set(nameKey, ts);
        }
      }

      if (latestDeletedAtByName.size > 0) {
        const curPersonnel = (
          await client.query("SELECT id, employee_code, full_name, created_at FROM personnel ORDER BY id ASC")
        ).rows;
        const ghostIds: number[] = [];
        const ghostCodes = new Set<string>();
        const ghostNames = new Set<string>();

        const byKey = new Map<string, any[]>();
        for (const p of curPersonnel) {
          const nk = personNameKey(p.full_name);
          if (!nk) continue;
          byKey.set(nk, [...(byKey.get(nk) || []), p]);
        }

        for (const [nk, delTs] of latestDeletedAtByName.entries()) {
          const rows = byKey.get(nk) || [];
          const hasNewerCreate = rows.some((r) => r.created_at && new Date(r.created_at).getTime() > delTs);
          if (hasNewerCreate) continue;
          for (const r of rows) {
            ghostIds.push(Number(r.id));
            for (const v of employeeCodeVariants(r.employee_code)) ghostCodes.add(v);
            ghostNames.add(nk);
          }
        }

        if (ghostIds.length > 0) {
          // CHỈ BÁO CÁO, không xóa: so khớp theo họ tên có thể trúng người khác cùng tên. Quản trị viên xem log
          // rồi tự xóa trên màn hình Nhân sự nếu đúng là bản ghi sót.
          const allU = (
            await client.query("SELECT id, username, full_name, role FROM users WHERE id <> 1 AND LOWER(username) <> 'admin' AND role <> 'admin'")
          ).rows;
          const wouldDeleteUsers = allU.filter((u) => {
            const nk = personNameKey(u.full_name);
            const uk = normalizePersonText(u.username).toLowerCase();
            return ghostNames.has(nk) || ghostCodes.has(uk);
          });
          const ghostRows = curPersonnel.filter((p) => ghostIds.includes(Number(p.id)));
          console.warn(
            "[MIGRATION:normalize_and_dedupe_personnel_v1] BÁO CÁO (không xóa) - nhân sự trùng tên với người đã bị xóa trong nhật ký:",
            JSON.stringify({
              personnel: ghostRows.map((p) => ({ id: p.id, employee_code: p.employee_code, full_name: p.full_name })),
              users: wouldDeleteUsers.map((u) => ({ id: u.id, username: u.username, full_name: u.full_name })),
            })
          );
        }
      }

      // 3. Gộp các bản ghi personnel & users còn trùng lặp theo (họ tên chuẩn hóa + phòng ban chuẩn hóa)
      const remainingPersonnel = (
        await client.query(
          "SELECT id, employee_code, full_name, department, position, email, phone, status FROM personnel ORDER BY id ASC"
        )
      ).rows;
      const groups = new Map<string, any[]>();
      for (const p of remainingPersonnel) {
        const nk = personNameKey(p.full_name);
        if (!nk) continue;
        const dk = normalizePersonText(p.department).toLowerCase();
        const gk = `${nk}::${dk}`;
        groups.set(gk, [...(groups.get(gk) || []), p]);
      }

      const codeRank = (code: string): number => {
        const c = normalizePersonText(code).toUpperCase();
        if (/^NV-ABT-[0-9]{1,5}$/.test(c)) return 0;
        if (/^NV-(TBR|TBRS|VIA)-[0-9]{1,5}$/.test(c)) return 1;
        if (/^[A-Z]+[0-9]{1,5}$/.test(c)) return 2;
        return 3; // NV-ABT-<stamp>-...
      };

      // CHỈ BÁO CÁO, không gộp / xóa: hai người khác nhau có thể trùng họ tên và phòng ban
      const duplicateReport: Array<{ keep: any; duplicates: any[] }> = [];
      for (const list of groups.values()) {
        if (list.length < 2) continue;
        list.sort((a, b) => {
          const aInactive = a.status === "INACTIVE" ? 1 : 0;
          const bInactive = b.status === "INACTIVE" ? 1 : 0;
          if (aInactive !== bInactive) return aInactive - bInactive;
          const ra = codeRank(a.employee_code);
          const rb = codeRank(b.employee_code);
          if (ra !== rb) return ra - rb;
          const ca = (a.email ? 1 : 0) + (a.phone ? 1 : 0);
          const cb = (b.email ? 1 : 0) + (b.phone ? 1 : 0);
          if (ca !== cb) return cb - ca;
          return Number(a.id) - Number(b.id);
        });

        const pick = (p: any) => ({ id: p.id, employee_code: p.employee_code, full_name: p.full_name, department: p.department, status: p.status });
        duplicateReport.push({ keep: pick(list[0]), duplicates: list.slice(1).map(pick) });
      }

      if (duplicateReport.length > 0) {
        console.warn(
          `[MIGRATION:normalize_and_dedupe_personnel_v1] BÁO CÁO (không xóa) - ${duplicateReport.length} nhóm nhân sự trùng họ tên + phòng ban:`,
          JSON.stringify(duplicateReport)
        );
      }

      await setFlag("migration_normalize_dedupe_personnel_v1");
    });

    // Đồng bộ mật khẩu từ bản ghi đã đổi mật khẩu (must_change_password = false) sang bản ghi alias trùng mã nhân viên (VD: TBR016 -> NV-TBR-016)
    // bị gán mật khẩu tạm khi đồng bộ nhân sự, đồng thời gỡ tạm khóa đăng nhập do thử lại nhiều lần.
    await step("heal_alias_user_passwords_v1", async () => {
      await client.query(`
        UPDATE users u_target
           SET password_hash = u_src.password_hash,
               must_change_password = false,
               failed_login_count = 0,
               locked_until = NULL
          FROM users u_src
         WHERE u_target.id != u_src.id
           AND COALESCE(u_target.must_change_password, false) = true
           AND COALESCE(u_src.must_change_password, false) = false
           AND u_src.password_hash IS NOT NULL AND u_src.password_hash <> ''
           AND (
             LOWER(u_target.username) = LOWER(REGEXP_REPLACE(u_src.username, '^(TBRS|TBR|VIA|ABT)-?([0-9]+)$', 'NV-\\1-\\2', 'i'))
             OR LOWER(u_target.username) = LOWER(REGEXP_REPLACE(u_src.username, '^NV-(TBRS|TBR|VIA|ABT)-?', '\\1', 'i'))
             OR (COALESCE(TRIM(u_target.full_name), '') <> '' AND LOWER(TRIM(u_target.full_name)) = LOWER(TRIM(u_src.full_name)))
           );
        UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE failed_login_count > 0 OR locked_until IS NOT NULL;
      `);
    });

    // Đổi & chuẩn hóa trực tiếp 3 mã Kit qPCR tôm 25 Test xuyên suốt Danh mục KD, Kho, Báo giá, SO, PR, PO, Phiếu giao:
    // SQS-203A -> MQS-203A (PDD Multiplex 25 Test), SQS-202A -> MQS-202A (TPD Multiplex 25 Test), Sqs-112a -> SQS-112A (WSSV 25 Test in hoa)
    await step("rename_pdd_tpd_wssv_25test_skus_v1", async () => {
      if (await flagDone("migration_rename_pdd_tpd_wssv_25test_skus_v1")) return;

      const renames: Array<[string, string]> = [
        ["SQS-203A", "MQS-203A"],
        ["SQS-202A", "MQS-202A"],
        ["SQS-112A", "SQS-112A"],
      ];
      const renameMap = new Map<string, string>(renames);
      const tokenRe = /\b(SQS-203A|SQS-202A|SQS-112A)\b/gi;
      const replaceSkuTokensInText = (txt: string): { next: string; changed: boolean } => {
        let changed = false;
        const next = txt.replace(tokenRe, (m) => {
          const mapped = renameMap.get(m.toUpperCase());
          if (mapped && mapped !== m) {
            changed = true;
            return mapped;
          }
          return m;
        });
        return { next, changed };
      };

      const rewriteJsonItemsArray = (arr: any[]): { next: any[]; changed: boolean } => {
        let changed = false;
        const codeKeys = ["code", "productCode", "product_code", "kd_item_code", "sku"];
        const nameKeys = ["name", "productName", "product_name", "kd_item_name", "title"];
        const next = arr.map((raw) => {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
          let rowChanged = false;
          const copy: Record<string, any> = { ...raw };
          for (const ck of codeKeys) {
            if (typeof copy[ck] === "string") {
              const mapped = renameMap.get(copy[ck].trim().toUpperCase());
              if (mapped && copy[ck] !== mapped) {
                copy[ck] = mapped;
                rowChanged = true;
              }
            }
          }
          for (const nk of nameKeys) {
            if (typeof copy[nk] === "string") {
              const r = replaceSkuTokensInText(copy[nk]);
              if (r.changed) {
                copy[nk] = r.next;
                rowChanged = true;
              }
            }
          }
          if (rowChanged) {
            changed = true;
            return copy;
          }
          return raw;
        });
        return { next, changed };
      };

      for (const [oldUpper, newCode] of renames) {
        // 1. catalog_items & catalog_item_history
        let targetCat = (await client.query("SELECT code, data FROM catalog_items WHERE code = $1", [newCode])).rows[0];
        const oldCats = (
          await client.query("SELECT code, data FROM catalog_items WHERE UPPER(TRIM(code)) = $1 AND code <> $2", [oldUpper, newCode])
        ).rows;
        for (const oc of oldCats) {
          const obj = oc.data && typeof oc.data === "object" ? { ...oc.data, code: newCode } : { code: newCode };
          if (typeof obj.name === "string") obj.name = replaceSkuTokensInText(obj.name).next;
          if (!targetCat) {
            await client.query("UPDATE catalog_items SET code = $1, data = $2::jsonb, updated_at = NOW() WHERE code = $3", [
              newCode,
              JSON.stringify(obj),
              oc.code,
            ]);
            targetCat = { code: newCode, data: obj };
          } else {
            await client.query("DELETE FROM catalog_items WHERE code = $1", [oc.code]);
          }
        }
        if (targetCat && targetCat.data?.code !== newCode) {
          const fixed = { ...(targetCat.data || {}), code: newCode };
          await client.query("UPDATE catalog_items SET data = $1::jsonb, updated_at = NOW() WHERE code = $2", [
            JSON.stringify(fixed),
            newCode,
          ]);
        }
        await client.query("UPDATE catalog_item_history SET code = $1 WHERE UPPER(TRIM(code)) = $2 AND code <> $1", [newCode, oldUpper]);

        // 2. products
        let targetProd = (await client.query("SELECT id, code FROM products WHERE code = $1", [newCode])).rows[0];
        const oldProds = (
          await client.query("SELECT id, code, name FROM products WHERE UPPER(TRIM(code)) = $1 AND code <> $2", [oldUpper, newCode])
        ).rows;
        for (const op of oldProds) {
          const nextName = typeof op.name === "string" ? replaceSkuTokensInText(op.name).next : op.name;
          if (!targetProd) {
            await client.query("UPDATE products SET code = $1, name = $2 WHERE id = $3", [newCode, nextName, op.id]);
            targetProd = { id: op.id, code: newCode };
          } else {
            await client.query("UPDATE inventory_items SET product_id = $1 WHERE product_id = $2", [targetProd.id, op.id]);
            await client.query("DELETE FROM products WHERE id = $1", [op.id]).catch(() => {});
          }
        }

        // 3. inventory_items
        let targetInv = (
          await client.query("SELECT id, quantity_on_hand, quantity_allocated FROM inventory_items WHERE product_code = $1", [newCode])
        ).rows[0];
        const oldInvs = (
          await client.query(
            "SELECT id, product_code, product_name, quantity_on_hand, quantity_allocated FROM inventory_items WHERE UPPER(TRIM(product_code)) = $1 AND product_code <> $2",
            [oldUpper, newCode]
          )
        ).rows;
        for (const oi of oldInvs) {
          const nextPName = typeof oi.product_name === "string" ? replaceSkuTokensInText(oi.product_name).next : oi.product_name;
          if (!targetInv) {
            await client.query(
              "UPDATE inventory_items SET product_code = $1, product_name = $2, last_updated = NOW() WHERE id = $3",
              [newCode, nextPName, oi.id]
            );
            targetInv = oi;
          } else {
            await client.query(
              `UPDATE inventory_items
                  SET quantity_on_hand = COALESCE(quantity_on_hand, 0) + $1,
                      quantity_allocated = COALESCE(quantity_allocated, 0) + $2,
                      last_updated = NOW()
                WHERE id = $3`,
              [Number(oi.quantity_on_hand) || 0, Number(oi.quantity_allocated) || 0, targetInv.id]
            );
            await client.query("DELETE FROM inventory_items WHERE id = $1", [oi.id]);
          }
        }

        // 4. inventory_lots
        const oldLots = (
          await client.query(
            "SELECT id, lot_number, warehouse_location, quantity_on_hand FROM inventory_lots WHERE UPPER(TRIM(product_code)) = $1 AND product_code <> $2",
            [oldUpper, newCode]
          )
        ).rows;
        for (const ol of oldLots) {
          const conflict = (
            await client.query(
              "SELECT id FROM inventory_lots WHERE product_code = $1 AND lot_number = $2 AND warehouse_location = $3 LIMIT 1",
              [newCode, ol.lot_number, ol.warehouse_location]
            )
          ).rows[0];
          if (conflict) {
            await client.query(
              "UPDATE inventory_lots SET quantity_on_hand = COALESCE(quantity_on_hand, 0) + $1, last_updated = NOW() WHERE id = $2",
              [Number(ol.quantity_on_hand) || 0, conflict.id]
            );
            await client.query("DELETE FROM inventory_lots WHERE id = $1", [ol.id]);
          } else {
            await client.query("UPDATE inventory_lots SET product_code = $1, last_updated = NOW() WHERE id = $2", [newCode, ol.id]);
          }
        }

        // 5. supplier_products
        const oldSps = (
          await client.query(
            "SELECT id, supplier_id FROM supplier_products WHERE UPPER(TRIM(product_code)) = $1 AND product_code <> $2",
            [oldUpper, newCode]
          )
        ).rows;
        for (const sp of oldSps) {
          const conflict = (
            await client.query("SELECT id FROM supplier_products WHERE supplier_id = $1 AND product_code = $2 LIMIT 1", [
              sp.supplier_id,
              newCode,
            ])
          ).rows[0];
          if (conflict) {
            await client.query("DELETE FROM supplier_products WHERE id = $1", [sp.id]);
          } else {
            await client.query("UPDATE supplier_products SET product_code = $1 WHERE id = $2", [newCode, sp.id]);
          }
        }

        // 6. Other relational tables with product_code
        await client.query("UPDATE inventory_reservations SET product_code = $1 WHERE UPPER(TRIM(product_code)) = $2 AND product_code <> $1", [
          newCode,
          oldUpper,
        ]);
        await client.query("UPDATE lot_recalls SET product_code = $1 WHERE UPPER(TRIM(product_code)) = $2 AND product_code <> $1", [
          newCode,
          oldUpper,
        ]);
        await client.query(
          "UPDATE product_components SET parent_product_code = $1 WHERE UPPER(TRIM(parent_product_code)) = $2 AND parent_product_code <> $1",
          [newCode, oldUpper]
        );
        await client.query(
          "UPDATE product_components SET component_code = $1 WHERE UPPER(TRIM(component_code)) = $2 AND component_code <> $1",
          [newCode, oldUpper]
        );
      }

      // 7. app_storage ('sales_commercial_products')
      const appCat = (await client.query("SELECT data FROM app_storage WHERE key = 'sales_commercial_products'")).rows[0];
      if (appCat && Array.isArray(appCat.data)) {
        const { next, changed } = rewriteJsonItemsArray(appCat.data);
        if (changed) {
          const deduped: any[] = [];
          const seenCodes = new Set<string>();
          for (let i = next.length - 1; i >= 0; i--) {
            const c = String(next[i]?.code || "").trim();
            if (c && seenCodes.has(c)) continue;
            if (c) seenCodes.add(c);
            deduped.unshift(next[i]);
          }
          await client.query(
            "UPDATE app_storage SET data = $1::jsonb, version = COALESCE(version, 1) + 1, updated_at = NOW() WHERE key = 'sales_commercial_products'",
            [JSON.stringify(deduped)]
          );
        }
      }

      // 8. JSONB document tables (Báo giá, Đơn hàng SO, Phiếu giao PGH, Đơn mua PO, Giao dịch kho PNK/PXK, Phiếu giao cầu nối Nhà máy)
      const jsonTables: Array<{ table: string; pk: string; col: string }> = [
        { table: "sales_quotations", pk: "id", col: "items" },
        { table: "sales_orders", pk: "id", col: "items" },
        { table: "sales_delivery_slips", pk: "id", col: "items" },
        { table: "stock_reservations", pk: "id", col: "items" },
        { table: "procurement_orders", pk: "id", col: "items" },
        { table: "inventory_transactions", pk: "id", col: "items" },
        { table: "factory_bridge_shipment", pk: "id", col: "lines" },
      ];
      for (const jt of jsonTables) {
        const reg = (await client.query("SELECT to_regclass($1) AS r", [`public.${jt.table}`])).rows[0]?.r;
        if (!reg) continue;
        const candRows = (
          await client.query(
            `SELECT ${jt.pk} AS pk, ${jt.col} AS arr
               FROM ${jt.table}
              WHERE ${jt.col}::text ~* '(SQS-203A|SQS-202A|SQS-112A)'`
          )
        ).rows;
        for (const r of candRows) {
          const parsed = typeof r.arr === "string" ? (() => { try { return JSON.parse(r.arr); } catch { return null; } })() : r.arr;
          if (!Array.isArray(parsed)) continue;
          const { next, changed } = rewriteJsonItemsArray(parsed);
          if (changed) {
            await client.query(`UPDATE ${jt.table} SET ${jt.col} = $1::jsonb WHERE ${jt.pk} = $2`, [JSON.stringify(next), r.pk]);
          }
        }
      }

      // 9. workflow_requests (Đề xuất mua hàng PR: product_info, title, description, results_summary JSON)
      const prCands = (
        await client.query(
          `SELECT id, title, product_info, description, results_summary
             FROM workflow_requests
            WHERE COALESCE(title, '') ~* '(SQS-203A|SQS-202A|SQS-112A)'
               OR COALESCE(product_info, '') ~* '(SQS-203A|SQS-202A|SQS-112A)'
               OR COALESCE(description, '') ~* '(SQS-203A|SQS-202A|SQS-112A)'
               OR COALESCE(results_summary, '') ~* '(SQS-203A|SQS-202A|SQS-112A)'`
        )
      ).rows;
      for (const pr of prCands) {
        const tRes = replaceSkuTokensInText(String(pr.title || ""));
        const pRes = replaceSkuTokensInText(String(pr.product_info || ""));
        const dRes = replaceSkuTokensInText(String(pr.description || ""));
        let nextSummary = pr.results_summary;
        let sumChanged = false;
        if (typeof pr.results_summary === "string" && pr.results_summary.trim()) {
          try {
            const parsed = JSON.parse(pr.results_summary);
            if (Array.isArray(parsed)) {
              const rw = rewriteJsonItemsArray(parsed);
              if (rw.changed) {
                nextSummary = JSON.stringify(rw.next);
                sumChanged = true;
              }
            } else {
              const tr = replaceSkuTokensInText(pr.results_summary);
              if (tr.changed) {
                nextSummary = tr.next;
                sumChanged = true;
              }
            }
          } catch {
            const tr = replaceSkuTokensInText(pr.results_summary);
            if (tr.changed) {
              nextSummary = tr.next;
              sumChanged = true;
            }
          }
        }
        if (tRes.changed || pRes.changed || dRes.changed || sumChanged) {
          await client.query(
            `UPDATE workflow_requests
                SET title = $1, product_info = $2, description = $3, results_summary = $4, updated_at = NOW()
              WHERE id = $5`,
            [
              pr.title != null ? tRes.next : null,
              pr.product_info != null ? pRes.next : null,
              pr.description != null ? dRes.next : null,
              nextSummary,
              pr.id,
            ]
          );
        }
      }

      await setFlag("migration_rename_pdd_tpd_wssv_25test_skus_v1");
    });
  } finally {
    if (locked) {
      await client.query("SELECT pg_advisory_unlock($1)", [INTEGRITY_MIGRATION_LOCK_KEY]).catch((e) =>
        console.error("[MIGRATION] advisory unlock failed:", e?.message)
      );
    }
    client.release();
  }
}

export async function ensurePersonnelTable() {
  if (isPersonnelEnsured) return;
  // Every concurrent caller awaits the same in-flight run (previously callers returned early
  // and could hit the DB before migrations had finished).
  if (!ensurePromise) {
    ensurePromise = ensurePersonnelTableImpl().finally(() => {
      ensurePromise = null;
    });
  }
  return ensurePromise;
}

async function ensurePersonnelTableImpl() {
  try {
    // 0. Ensure all core database tables exist from schema.sql
    try {
      const candidates = [
        path.join(process.cwd(), "src/backend/db/schema.sql"),
        path.join(__dirname, "schema.sql"),
        "/var/www/TBR-portal/src/backend/db/schema.sql",
        "/var/www/tbr-portal/src/backend/db/schema.sql"
      ];
      for (const p of candidates) {
        if (fs.existsSync(p)) {
          const sql = fs.readFileSync(p, "utf-8");
          await pool.query(sql);
          break;
        }
      }
    } catch (e: any) {
      console.warn("Could not execute schema.sql:", e?.message);
    }

    // 0b. schema.sql chỉ có cấu trúc, không có ràng buộc UNIQUE mà các lệnh ON CONFLICT bên dưới cần:
    //     trên CSDL mới, tạo tài khoản admin / nhân sự / liên kết Zalo bị lỗi và các migration sau đó không chạy.
    //     Tạo chỉ mục duy nhất khi cột chưa có (CSDL đang chạy đã có ràng buộc thì bỏ qua).
    for (const [table, column] of [
      ["users", "username"],
      ["personnel", "employee_code"],
      ["sales_contracts", "contract_code"],
      ["zalo_user_bindings", "employee_id"],
      ["zalo_user_bindings", "zalo_user_id"],
    ] as const) {
      try {
        const exists = await pool.query(
          `SELECT 1 FROM pg_index i
             JOIN pg_class t ON t.oid = i.indrelid
             JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = i.indkey[0]
            WHERE t.relname = $1 AND a.attname = $2 AND i.indisunique AND i.indnatts = 1
            LIMIT 1`,
          [table, column]
        );
        if (exists.rows.length === 0) {
          await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${table}_${column}_uidx ON ${table} (${column})`);
        }
      } catch (e: any) {
        console.error(`[MIGRATION] Không tạo được ràng buộc duy nhất ${table}.${column}:`, e?.message);
      }
    }

    // 1. Ensure columns exist on users table
    try {
      await pool.query(`
        ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions JSONB DEFAULT '{}';
        ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS department VARCHAR(100);
        ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMP WITH TIME ZONE;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;
      `);
    } catch (e: any) {
      console.warn("Could not alter users table:", e?.message);
    }

    // 2. Ensure audit_logs table exists
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS audit_logs (
          id SERIAL PRIMARY KEY,
          action VARCHAR(100),
          module VARCHAR(100),
          details TEXT,
          actor_username VARCHAR(100),
          actor_name VARCHAR(150),
          ip_address VARCHAR(50),
          created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS user_agent TEXT;
      `);
    } catch (e: any) {
      console.warn("Could not create audit_logs table:", e?.message);
    }

    // 3. Drop unique constraint on users.email so multiple personnel can share department email
    try {
      await pool.query(`
        ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_key;
        DROP INDEX IF EXISTS users_email_key;
      `);
    } catch (e: any) {
      console.warn("Could not drop users_email_key constraint:", e?.message);
    }

    // 3b. Ensure unique indexes for ON CONFLICT targets
    try {
      await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS products_code_uidx ON products (code);
        CREATE UNIQUE INDEX IF NOT EXISTS sales_customers_code_uidx ON sales_customers (customer_code);
        CREATE UNIQUE INDEX IF NOT EXISTS procurement_suppliers_code_uidx ON procurement_suppliers (supplier_code);
        ALTER TABLE procurement_suppliers ADD COLUMN IF NOT EXISTS short_name VARCHAR(100);
        CREATE UNIQUE INDEX IF NOT EXISTS inventory_items_product_code_uidx ON inventory_items (product_code);
        CREATE UNIQUE INDEX IF NOT EXISTS procurement_orders_po_code_uidx ON procurement_orders (po_code);
        ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS quantity_reserved INTEGER DEFAULT 0;
        ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS quantity_available INTEGER DEFAULT 0;

        CREATE TABLE IF NOT EXISTS supplier_products (
          id SERIAL PRIMARY KEY,
          supplier_id INTEGER NOT NULL REFERENCES procurement_suppliers(id) ON DELETE CASCADE,
          product_code VARCHAR(100) NOT NULL,
          product_name VARCHAR(255) NOT NULL,
          specification VARCHAR(255),
          unit VARCHAR(50) DEFAULT 'Cái',
          currency VARCHAR(10) DEFAULT 'VND',
          purchase_price NUMERIC DEFAULT 0,
          tax_rate NUMERIC DEFAULT 0,
          lead_time_days INTEGER DEFAULT 7,
          min_order_qty INTEGER DEFAULT 1,
          notes TEXT,
          price_history JSONB DEFAULT '[]'::jsonb,
          last_updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT supplier_products_unique UNIQUE (supplier_id, product_code)
        );
        CREATE INDEX IF NOT EXISTS idx_supplier_products_supplier ON supplier_products (supplier_id);
        CREATE INDEX IF NOT EXISTS idx_supplier_products_code ON supplier_products (product_code);
      `);
    } catch (e: any) {
      console.warn("Could not create unique indexes or alter inventory_items:", e?.message);
    }

    // 4. Ensure personnel table exists
    await pool.query(`
      CREATE TABLE IF NOT EXISTS personnel (
        id SERIAL PRIMARY KEY,
        employee_code VARCHAR(50) UNIQUE,
        full_name VARCHAR(150) NOT NULL,
        department VARCHAR(100),
        position VARCHAR(150),
        email VARCHAR(150),
        phone VARCHAR(50),
        date_of_birth DATE,
        status VARCHAR(50) DEFAULT 'ACTIVE',
        created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
      ALTER TABLE personnel ADD COLUMN IF NOT EXISTS date_of_birth DATE;
    `);

    // 5. Ensure an admin account exists. A brand-new database gets INITIAL_ADMIN_PASSWORD or a random
    //    one-time password printed once in the server log (it used to be the well-known "123456").
    const initialAdminPassword = (process.env.INITIAL_ADMIN_PASSWORD || "").trim() || generateTemporaryPassword(14);
    const adminIns = await pool.query(
      `INSERT INTO users (username, password_hash, full_name, role, department, email, is_active, must_change_password)
       VALUES ('admin', $1, 'Quản Trị Viên Hệ Thống', 'admin', 'Ban Giám Đốc', 'admin@tbrscientific.com', true, true)
       ON CONFLICT (username) DO NOTHING
       RETURNING id`,
      [hashPassword(initialAdminPassword)]
    );
    if (adminIns.rows.length > 0 && !process.env.INITIAL_ADMIN_PASSWORD) {
      console.warn(`⚠️ Đã tạo tài khoản "admin" với mật khẩu tạm: ${initialAdminPassword} (bắt buộc đổi ở lần đăng nhập đầu).`);
    }

    // 6-7. The former one-time "personnel reset" / "ghost cleanup" migrations deleted every user except admin
    //      whenever their flag row was missing from app_storage (restored backup, deleted key): removed.
    // 7b. Accounts are no longer created for every personnel row at start-up with the shared password "123456":
    //      an administrator creates them (Cấu hình > Đồng bộ từ nhân sự), which issues a temporary password per person.

    // 8. Architectural Solution: Optimistic Locking for app_storage
    try {
      await pool.query(`
        ALTER TABLE app_storage ADD COLUMN IF NOT EXISTS version INTEGER DEFAULT 1;
      `);
    } catch (e: any) {
      console.warn("Could not add version column to app_storage:", e?.message);
    }

    // 9. Architectural Solution: Relational table for sales_delivery_slips
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS sales_delivery_slips (
          id SERIAL PRIMARY KEY,
          slip_code VARCHAR(100) NOT NULL UNIQUE,
          order_id VARCHAR(100),
          order_code VARCHAR(100),
          customer_name VARCHAR(255),
          customer_address TEXT,
          customer_phone VARCHAR(50),
          customer_contact VARCHAR(150),
          delivery_date VARCHAR(50),
          timeliness VARCHAR(100),
          dispatch_location VARCHAR(255),
          dispatcher_name VARCHAR(150),
          dispatcher_phone VARCHAR(50),
          creator_name VARCHAR(150),
          notes TEXT,
          items JSONB DEFAULT '[]'::jsonb,
          invoice_number VARCHAR(100),
          invoice_date VARCHAR(50),
          status VARCHAR(50) DEFAULT 'COMPLETED',
          created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );
        CREATE UNIQUE INDEX IF NOT EXISTS sales_delivery_slips_code_uidx ON sales_delivery_slips (slip_code);
      `);

      // Auto-migrate from app_storage if table is empty
      const slipCountRes = await pool.query(`SELECT COUNT(*) as count FROM sales_delivery_slips`);
      if (parseInt(slipCountRes.rows[0]?.count || "0") === 0) {
        const storageSlips = await pool.query(`SELECT data FROM app_storage WHERE key = 'sales_delivery_slips'`);
        if (storageSlips.rows.length > 0 && Array.isArray(storageSlips.rows[0].data)) {
          const list = storageSlips.rows[0].data;
          for (const s of list) {
            if (s && (s.id || s.slip_code || s.slipCode)) {
              const code = s.id || s.slip_code || s.slipCode;
              await pool.query(
                `INSERT INTO sales_delivery_slips (
                  slip_code, order_id, order_code, customer_name, customer_address, 
                  customer_phone, customer_contact, delivery_date, timeliness, 
                  dispatch_location, dispatcher_name, dispatcher_phone, creator_name, 
                  notes, items, invoice_number, invoice_date, status
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16, $17, $18)
                ON CONFLICT (slip_code) DO NOTHING`,
                [
                  code,
                  s.orderId || s.order_id || null,
                  s.orderCode || s.order_code || null,
                  s.customerName || s.customer_name || null,
                  s.customerAddress || s.customer_address || null,
                  s.customerPhone || s.customer_phone || null,
                  s.customerContact || s.customer_contact || null,
                  s.deliveryDate || s.delivery_date || null,
                  s.timeliness || null,
                  s.dispatchLocation || s.dispatch_location || null,
                  s.dispatcherName || s.dispatcher_name || null,
                  s.dispatcherPhone || s.dispatcher_phone || null,
                  s.creatorName || s.creator_name || null,
                  s.notes || null,
                  JSON.stringify(s.items || []),
                  s.invoiceNumber || s.invoice_number || null,
                  s.invoiceDate || s.invoice_date || null,
                  s.status || "COMPLETED"
                ]
              );
            }
          }
        }
      }
    } catch (e: any) {
      console.warn("Could not ensure sales_delivery_slips table or migrate data:", e?.message);
    }

    // 10. Data-integrity migrations (Deep Code Audit): ledgers, unique codes, lots, CHECKs, chat DDL
    try {
      await runIntegrityMigrations();
    } catch (e: any) {
      console.error("Could not run integrity migrations:", e?.message);
    }

    isPersonnelEnsured = true;
  } catch (err) {
    console.error("Failed to ensure personnel table:", err);
  }
}

export async function query(text: string, params?: any[]) {
  if (!isPersonnelEnsured) {
    await ensurePersonnelTable();
  }
  const start = Date.now();
  const res = await pool.query(text, params);
  const duration = Date.now() - start;
  if (process.env.NODE_ENV === "development" && duration > 500) {
    console.log("[DB QUERY SLOW]", { text, duration, rows: res.rowCount });
  }
  return res;
}

// audit_logs.user_agent (browser / device of sign-ins): added on first use, so a login that arrives before the startup
// migrations still records it.
let auditUserAgentColumnReady = false;

export async function logAudit(
  action: string,
  module: string,
  details: string,
  actorUsername = "system",
  actorName = "Hệ Thống",
  ip = "127.0.0.1",
  userAgent: string | null = null
) {
  // Calls that do not name the actor are attributed to the signed-in user of the current request
  if (actorUsername === "system") {
    const ctx = auditActorStore.getStore();
    if (ctx) {
      actorUsername = ctx.username;
      actorName = ctx.fullName;
    }
  }
  try {
    if (userAgent) {
      if (!auditUserAgentColumnReady) {
        await query("ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS user_agent TEXT");
        auditUserAgentColumnReady = true;
      }
      await query(
        "INSERT INTO audit_logs (action, module, details, actor_username, actor_name, ip_address, user_agent) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        [action, module, details, actorUsername, actorName, ip, userAgent.slice(0, 500)]
      );
      return;
    }
    await query(
      "INSERT INTO audit_logs (action, module, details, actor_username, actor_name, ip_address) VALUES ($1, $2, $3, $4, $5, $6)",
      [action, module, details, actorUsername, actorName, ip]
    );
  } catch (e) {
    console.error("Failed to write audit log:", e);
  }
}

export default pool;


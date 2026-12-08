import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { query, logAudit } from "@/backend/db/db";
import { getAuthorizedUser, isAdminUser, unauthorizedResponse } from "@/backend/services/authz";
import { withTransaction, type Tx } from "@/factory/core/db";
import { raiseDeviation } from "@/factory/qms/incidents";
import type { AuthzActor } from "@/factory/core/authz";

export const dynamic = "force-dynamic";

/**
 * Cầu nối 2 chiều Khiếu nại & Sự cố Khách hàng (`customer_incidents`) từ Khối Kinh doanh / Application
 * sang Phòng QA/QC và Quản lý các phòng ban trong Khối Kỹ thuật (Sản xuất Kit, Oligo, KTCN, R&D, Kho Nhà máy, PGĐ Kỹ thuật).
 */
export async function GET(request: NextRequest) {
  try {
    const me = await getAuthorizedUser(request);
    if (!me) return unauthorizedResponse();

    const { searchParams } = new URL(request.url);
    const state = searchParams.get("state") || "";
    const q = String(searchParams.get("q") || "").trim();

    const rowsRes = await query(
      `SELECT id, incident_code, customer_name, customer_phone, organization, order_code,
              product_code, product_name, lot_number, incident_category, incident_categories,
              severity, patient_impact, instrument_model, affected_tests, description, attachments,
              status, current_step, resolution_status, handled_by, assigned_to,
              root_cause_data, investigation_details, root_cause_conclusion,
              final_customer_solution, corrective_actions, preventive_actions,
              not_real_issue_reason, capa_action, source, reported_by, reported_by_dept,
              created_at, updated_at
         FROM customer_incidents
        WHERE ($1 = ''
               OR ($1 = 'done' AND (COALESCE(current_step, '') = 'Completed' OR COALESCE(status, '') = 'RESOLVED'))
               OR ($1 = 'open' AND COALESCE(current_step, '') <> 'Completed' AND COALESCE(status, '') <> 'RESOLVED'))
          AND ($2 = ''
               OR LOWER(COALESCE(incident_code, '')) LIKE '%' || LOWER($2) || '%'
               OR LOWER(COALESCE(customer_name, '')) LIKE '%' || LOWER($2) || '%'
               OR LOWER(COALESCE(organization, '')) LIKE '%' || LOWER($2) || '%'
               OR LOWER(COALESCE(product_code, '')) LIKE '%' || LOWER($2) || '%'
               OR LOWER(COALESCE(product_name, '')) LIKE '%' || LOWER($2) || '%'
               OR LOWER(COALESCE(lot_number, '')) LIKE '%' || LOWER($2) || '%'
               OR LOWER(COALESCE(description, '')) LIKE '%' || LOWER($2) || '%')
        ORDER BY updated_at DESC NULLS LAST, id DESC
        LIMIT 300`,
      [state === "open" || state === "done" ? state : "", q]
    );

    // Đối chiếu các phiếu Sai lệch / CAPA QMS đã mở từ mã sự cố INC-...
    const devMap = new Map<string, { id: string; code: string; status: string; severity: string }>();
    try {
      const devs = (
        await query(
          `SELECT id, code, status, severity, description
             FROM qms.deviation
            WHERE description ILIKE '%INC-%'
            ORDER BY created_at DESC
            LIMIT 300`
        )
      ).rows;
      for (const d of devs) {
        const m = String(d.description || "").match(/\b(INC-[A-Z0-9-]+)\b/i);
        if (m) {
          const codeKey = m[1].toUpperCase();
          if (!devMap.has(codeKey)) {
            devMap.set(codeKey, { id: d.id, code: d.code, status: d.status, severity: d.severity });
          }
        }
      }
    } catch {
      // qms.deviation table might not exist in stripped test environments
    }

    const incidents = rowsRes.rows.map((r: any) => ({
      ...r,
      linked_deviation: devMap.get(String(r.incident_code || "").toUpperCase()) ?? null,
    }));

    const openCount = incidents.filter(
      (i: any) => String(i.current_step || "") !== "Completed" && String(i.status || "") !== "RESOLVED"
    ).length;

    return NextResponse.json({
      incidents,
      total: incidents.length,
      open_count: openCount,
    });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Lỗi máy chủ" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const me = await getAuthorizedUser(request);
    if (!me) return unauthorizedResponse();

    const body = await request.json();
    const action = String(body?.action || "").trim();

    if (action === "add_tech_feedback") {
      const incidentId = Number(body?.incident_id);
      const content = String(body?.content || "").trim();
      const sampleCheckResult = String(body?.sample_check_result || "").trim();
      if (!incidentId || !content) {
        return NextResponse.json({ error: "Vui lòng nhập nội dung phản hồi kỹ thuật / QA." }, { status: 400 });
      }

      const found = (
        await query("SELECT id, incident_code, investigation_details, product_code, lot_number, customer_name FROM customer_incidents WHERE id = $1", [
          incidentId,
        ])
      ).rows[0];
      if (!found) {
        return NextResponse.json({ error: "Không tìm thấy hồ sơ sự cố." }, { status: 404 });
      }

      let details: Record<string, any> = {};
      if (found.investigation_details && typeof found.investigation_details === "object") {
        details = { ...found.investigation_details };
      } else if (typeof found.investigation_details === "string" && found.investigation_details.trim()) {
        try {
          details = JSON.parse(found.investigation_details);
        } catch {
          details = {};
        }
      }

      const existingNotes: any[] = Array.isArray(details.factory_tech_notes) ? [...details.factory_tech_notes] : [];
      const entry = {
        id: `tn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        author: me.full_name || me.username,
        dept: me.department || "Khối Kỹ thuật / QA-QC",
        role: me.role || "",
        sample_check_result: sampleCheckResult || null,
        content,
        created_at: new Date().toISOString(),
      };
      existingNotes.push(entry);
      details.factory_tech_notes = existingNotes;

      await query(
        "UPDATE customer_incidents SET investigation_details = $2::jsonb, updated_at = NOW() WHERE id = $1",
        [incidentId, JSON.stringify(details)]
      );
      await logAudit(
        "TECH_QA_FEEDBACK",
        "CUSTOMER_INCIDENT",
        `${me.full_name || me.username} (${me.department || "Kỹ thuật"}) phản hồi sự cố ${found.incident_code}: ${content.slice(0, 120)}`
      );

      return NextResponse.json({ success: true, note: entry });
    }

    if (action === "open_qms_deviation") {
      const incidentId = Number(body?.incident_id);
      if (!incidentId) {
        return NextResponse.json({ error: "Thiếu ID sự cố." }, { status: 400 });
      }
      const inc = (
        await query(
          "SELECT id, incident_code, customer_name, product_code, product_name, lot_number, severity, description FROM customer_incidents WHERE id = $1",
          [incidentId]
        )
      ).rows[0];
      if (!inc) {
        return NextResponse.json({ error: "Không tìm thấy hồ sơ sự cố." }, { status: 404 });
      }

      const actor: AuthzActor = {
        userId: Number(me.id),
        name: me.full_name || me.username,
        isPortalAdmin: isAdminUser(me),
        isRootAdmin: String(me.role || "").toLowerCase() === "admin" || String(me.username || "").toLowerCase() === "admin",
        requestId: crypto.randomUUID(),
        ip: undefined,
      };

      const sevUpper = String(inc.severity || "MEDIUM").toUpperCase();
      const mappedSeverity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL" =
        sevUpper === "CRITICAL" ? "CRITICAL" : sevUpper === "HIGH" ? "HIGH" : sevUpper === "LOW" ? "LOW" : "MEDIUM";

      const createdDev = await withTransaction(async (tx: Tx) => {
        const matchedLot = inc.lot_number
          ? (
              await tx.query("SELECT id, item_id FROM inv.lot WHERE upper(code) = upper($1) LIMIT 1", [
                String(inc.lot_number).trim(),
              ])
            ).rows[0]
          : null;

        const raised = await raiseDeviation(tx, actor, {
          source_module: "QMS",
          entity_type: matchedLot ? "LOT" : "OTHER",
          entity_id: matchedLot?.id ?? null,
          severity: mappedSeverity,
          description: `[Khiếu nại KH ${inc.incident_code}] KH: ${inc.customer_name} · SP: ${inc.product_code || "—"} ${inc.product_name || ""} · Lô: ${inc.lot_number || "—"}. Mô tả: ${String(inc.description || "").slice(0, 500)}`,
        });
        return (
          await tx.query("SELECT id, code, status, severity FROM qms.deviation WHERE id = $1", [raised.deviation_id])
        ).rows[0];
      });

      return NextResponse.json({
        success: true,
        deviation: createdDev
          ? { id: createdDev.id, code: createdDev.code, status: createdDev.status, severity: createdDev.severity }
          : null,
      });
    }

    return NextResponse.json({ error: "Hành động không hợp lệ." }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Lỗi máy chủ" }, { status: 500 });
  }
}

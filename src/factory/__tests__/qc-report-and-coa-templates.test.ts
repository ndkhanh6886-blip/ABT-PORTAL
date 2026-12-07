import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeFactoryPool, getFactoryPool, withTransaction } from "../core/db";
import { syncPermissions, type AuthzActor } from "../core/authz";
import { preAuthenticate, runTransition, type MachineDef, type TransitionRequest } from "../core/stateMachine";
import { createUser, grant } from "./helpers";
import { makeItem, makeSite, stockedLot } from "../inv/__tests__/fixtures";
import { createSpecDraft, specMachine } from "../qms/specs";
import { createQcTest, qcTestMachine, saveResults } from "../qms/qcTests";
import { coaForTest } from "../qms/coa";
import { issueCoaFromQcTest, loadQcFormsConfig, saveCoaTemplateConfig } from "../qms/qaOps";
import { listQualityRecords } from "../kit/qualityTrace";
import {
  DEFAULT_COA_TEMPLATES,
  DEFAULT_QC_FORMS_CONFIG,
  DEFAULT_QC_STAFF_SIGNATURES,
  normalizeQcFormsConfig,
  resolveCoaTemplate,
  resolveQcSignature,
  suggestCoaTemplateKey,
} from "../../frontend/factory/qcSignatures";
import {
  buildCoaCertificateHtml,
  buildQcTestReportHtml,
  prepareCoaCertificateModel,
} from "../../frontend/factory/coa";
import "../modules";

const PIN = "482910";
const signed = { credential: { method: "PIN" as const, secret: PIN } };
const uniq = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

async function act<S extends string, R extends { id: string; status: S; version: number }>(
  machine: MachineDef<S, R>,
  actor: AuthzActor,
  id: string,
  action: string,
  extra: Partial<TransitionRequest> = {}
): Promise<R> {
  const row = (await getFactoryPool().query(`SELECT status, version FROM ${machine.table} WHERE id = $1`, [id])).rows[0];
  const req: TransitionRequest = { id, action, expectedVersion: row.version, ...extra };
  if (extra.credential) await preAuthenticate(machine, row.status, req, actor);
  return withTransaction((tx) =>
    runTransition(tx, machine, actor, req, extra.credential ? { signerAuthenticated: true } : {})
  );
}

beforeAll(() => withTransaction((tx) => syncPermissions(tx)));
afterAll(closeFactoryPool);

describe("QC Test Report (BM-QC-TR-01), COA (BM-QC-COA-01), Multilingual Export & Staff Signatures", () => {
  it("1. Ships all 8 HR QA/QC staff (NV-ABT-059..066) and 7 valid handwritten signature PNG files in public/signatures/qc/", () => {
    const sigDir = path.resolve(process.cwd(), "public", "signatures", "qc");
    expect(DEFAULT_QC_STAFF_SIGNATURES).toHaveLength(8);
    expect(DEFAULT_QC_STAFF_SIGNATURES.map((s) => s.emp_code)).toEqual([
      "NV-ABT-059",
      "NV-ABT-060",
      "NV-ABT-061",
      "NV-ABT-062",
      "NV-ABT-063",
      "NV-ABT-064",
      "NV-ABT-065",
      "NV-ABT-066",
    ]);

    const expectedFiles = [
      "chukythaotrinh.png",
      "chukythithong.png",
      "chukyngocmai.png",
      "chukyyennhi1.png",
      "chukyyenngoc.png",
      "chukykimanh.png",
      "chukykieumi.png",
    ];

    for (const file of expectedFiles) {
      const fullPath = path.join(sigDir, file);
      expect(fs.existsSync(fullPath)).toBe(true);
      const buf = fs.readFileSync(fullPath);
      expect(buf.length).toBeGreaterThan(1000);
      // Verify PNG magic signature: 89 50 4E 47
      expect(buf.subarray(0, 4).toString("hex")).toBe("89504e47");
    }
  });

  it("2. Resolves QC staff signatures by full name, HR NV-ABT-xxx code, formatted label, and upgrades legacy NV.QC* codes", () => {
    const cfg = normalizeQcFormsConfig(null, null);

    expect(resolveQcSignature("Phan Thị Thảo Trinh", "MANAGER", cfg).signatureUrl).toBe("/signatures/qc/chukythaotrinh.png");
    expect(resolveQcSignature("Nguyễn Thị Thông", "ANALYST", cfg).signatureUrl).toBe("/signatures/qc/chukythithong.png");
    expect(resolveQcSignature("Bạch Ngọc Mai", "ANALYST", cfg).signatureUrl).toBe("/signatures/qc/chukyngocmai.png");
    expect(resolveQcSignature("Nguyễn Ngọc Yến Nhi", "ANALYST", cfg).signatureUrl).toBe("/signatures/qc/chukyyennhi1.png");
    expect(resolveQcSignature("Phan Yến Ngọc", "ANALYST", cfg).signatureUrl).toBe("/signatures/qc/chukyyenngoc.png");
    expect(resolveQcSignature("Huỳnh Thị Kim Anh", "ANALYST", cfg).signatureUrl).toBe("/signatures/qc/chukykimanh.png");
    expect(resolveQcSignature("Lâm Kiều Mi", "ANALYST", cfg).signatureUrl).toBe("/signatures/qc/chukykieumi.png");
    expect(resolveQcSignature("Ngụy Thảo Ngân", "ANALYST", cfg).entry?.emp_code).toBe("NV-ABT-066");

    // Lookup by official HR employee_code, formatted label, backward-compatible NV.QC* alias, and accent-stripped name
    expect(resolveQcSignature("NV-ABT-065", "ANALYST", cfg).displayName).toBe("Lâm Kiều Mi");
    expect(resolveQcSignature("NV-ABT-060", "ANALYST", cfg).signatureUrl).toBe("/signatures/qc/chukythithong.png");
    expect(resolveQcSignature("Nguyễn Thị Thông (NV-ABT-060 · Nhân viên QC)", "ANALYST", cfg).signatureUrl).toBe("/signatures/qc/chukythithong.png");
    expect(resolveQcSignature("NV.QC09", "ANALYST", cfg).displayName).toBe("Lâm Kiều Mi");
    expect(resolveQcSignature("nguyen thi thong", "ANALYST", cfg).signatureUrl).toBe("/signatures/qc/chukythithong.png");
    expect(resolveQcSignature("Thao Trinh", "MANAGER", cfg).signatureUrl).toBe("/signatures/qc/chukythaotrinh.png");

    // Automatic upgrade of legacy saved NV.QC01..09 codes + dynamic HR hire sync while keeping custom uploaded image
    const upgraded = normalizeQcFormsConfig(
      null,
      {
        staff_signatures: [
          {
            id: "nv-qc01",
            emp_code: "NV.QC01",
            full_name: "Phan Thị Thảo Trinh",
            title_vi: "Phó Trưởng phòng QC-QA",
            title_en: "Deputy QC/QA Manager",
            role: "MANAGER",
            signature_url: "data:image/png;base64,iVBORw0KGgo=",
            aliases: [],
          },
        ],
      },
      [
        { employee_code: "NV-ABT-059", full_name: "Phan Thị Thảo Trinh", position: "Phó Trưởng phòng QC-QA" },
        { employee_code: "NV-ABT-099", full_name: "Trần Thị Kiểm Nghiệm Mới", position: "Nhân viên QC" },
      ]
    );
    const mgr = upgraded.staff_signatures.find((s) => s.full_name === "Phan Thị Thảo Trinh");
    expect(mgr?.emp_code).toBe("NV-ABT-059");
    expect(mgr?.signature_url).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(upgraded.staff_signatures.some((s) => s.emp_code === "NV-ABT-066" && s.full_name === "Ngụy Thảo Ngân")).toBe(true);
    expect(upgraded.staff_signatures.some((s) => s.emp_code === "NV-ABT-099" && s.full_name === "Trần Thị Kiểm Nghiệm Mới")).toBe(true);

    // Generic manager label or empty name falls back to default QC/QA Manager (Phan Thị Thảo Trinh),
    // while an unrecognized custom person name never forges another employee's handwritten signature.
    const genericMgr = resolveQcSignature("Trưởng Phòng QA/QC", "MANAGER", cfg);
    expect(genericMgr.signatureUrl).toBe("/signatures/qc/chukythaotrinh.png");
    expect(genericMgr.displayName).toBe("Phan Thị Thảo Trinh");

    const customNoSigMgr = resolveQcSignature("Unknown Manager Name", "MANAGER", cfg);
    expect(customNoSigMgr.signatureUrl).toBeNull();
    expect(customNoSigMgr.displayName).toBe("Unknown Manager Name");

    const emptyMgr = resolveQcSignature("", "MANAGER", cfg);
    expect(emptyMgr.displayName).toBe("Phan Thị Thảo Trinh");
    expect(emptyMgr.signatureUrl).toBe("/signatures/qc/chukythaotrinh.png");
  });

  it("3. Renders detailed QC Test Report HTML (BM-QC-TR-01) with Method, Equipment, Measured Values & Signatures", () => {
    const html = buildQcTestReportHtml({
      test: {
        id: "t-1",
        code: "QC-26-1276",
        test_kind: "FQC",
        status: "REVIEWED",
        overall_result: "PASS",
        spec_code: "TCCS 222:2024/ABTLH",
        spec_version: 1,
        analyst_name: "Nguyễn Thị Thông",
        reviewer_name: "Phan Thị Thảo Trinh",
        parameters: [
          {
            id: "p1",
            seq: 1,
            name: "Đo pH dung dịch đệm",
            method: "Đo bằng máy đo pH (SOP-QC-05)",
            equipment_name: "Máy đo pH Mettler Toledo FP20",
            value_type: "NUMERIC",
            lower_limit: 7.0,
            upper_limit: 7.5,
            unit: "pH",
          },
          {
            id: "p2",
            seq: 2,
            name: "Độ nhạy phản ứng qPCR (Ct)",
            method: "Chạy Real-time PCR chuẩn nội",
            equipment_name: "Máy CFX96 Bio-Rad",
            value_type: "NUMERIC",
            upper_limit: 28,
            unit: "Ct",
          },
        ],
        results: [
          { parameter_id: "p1", value_numeric: 7.21, passed: true },
          { parameter_id: "p2", value_numeric: 24.35, passed: true },
        ],
      },
      lot: {
        code: "B2611146",
        item_code: "DD-103",
        item_name: "ABT® Cervical Cytology Kit",
        kd_po_code: "PO-26-0937",
        mfg_date: "2026-11-14",
        expiry_date: "2027-11-14",
        lot_qty: 7,
        uom: "Bộ",
        tests_per_kit: 25,
        bom_storage_condition: "RT",
        tccs_code: "TCCS 222:2024/ABTLH",
      },
      signature: {
        signer_name: "Phan Thị Thảo Trinh",
        signed_at: "2026-11-14T10:00:00Z",
      },
    });

    expect(html).toContain("QUALITY TEST REPORT");
    expect(html).toContain("PHIẾU TRẢ KẾT QUẢ KIỂM TRA CHẤT LƯỢNG THÀNH PHẨM");
    expect(html).toContain("BM-QC-TR-01");
    expect(html).toContain("TR-B2611146");
    expect(html).toContain("QC-26-1276");
    expect(html).toContain("Phương pháp:");
    expect(html).toContain("Thiết bị:");
    expect(html).toContain("Máy đo pH Mettler Toledo FP20");
    expect(html).toContain("Máy CFX96 Bio-Rad");
    expect(html).toContain("7,21");
    expect(html).toContain("24,35");
    expect(html).toContain("/signatures/qc/chukythithong.png");
    expect(html).toContain("/signatures/qc/chukythaotrinh.png");
  });

  it("4. Renders COA (BM-QC-COA-01) in TCCS_CONFORMANCE mode across BI, VI, and EN without leaking internal numeric values", () => {
    const sampleCoa = {
      id: "coa-1",
      code: "COA-B2611150",
      qc_test_code: "QC-26-1282",
      product_code: "DD-103",
      product_name: "ABT® Cervical Cytology Kit",
      lot_code: "B2611150",
      kd_po_code: "PO-26-0937",
      mfg_date: "2026-11-14",
      expiry_date: "2027-11-14",
      good_qty: 7,
      uom: "Bộ",
      tests_per_kit: 25,
      bom_storage_condition: "15-25 °C",
      tccs_code: "TCCS 222:2024/ABTLH",
      analyst_name: "Lâm Kiều Mi",
      issued_by_name: "Phan Thị Thảo Trinh",
      issued_at: "2026-11-14T11:00:00Z",
      qc_results_snapshot: [
        {
          seq: 1,
          parameter_name: "Đo pH nội bộ",
          method: "SOP-QC-05",
          spec_limit: "7.0 - 7.5",
          observed_value: "7.218",
          passed: true,
        },
        {
          seq: 2,
          parameter_name: "Ct nội bộ",
          method: "qPCR",
          spec_limit: "<= 28 Ct",
          observed_value: "24.391",
          passed: true,
        },
      ],
    };

    const htmlBi = buildCoaCertificateHtml(sampleCoa, null, "BI");
    expect(htmlBi).toContain("CERTIFICATE OF ANALYSIS (COA)");
    expect(htmlBi).toContain("PHIẾU PHÂN TÍCH KẾT QUẢ KIỂM NGHIỆM THÀNH PHẨM");
    expect(htmlBi).toContain("BM-QC-COA-01");
    expect(htmlBi).toContain("COA-B2611150");
    expect(htmlBi).toContain("QC-26-1282");
    expect(htmlBi).toContain("PO-26-0937");
    expect(htmlBi).toContain("Cảm quan và kỹ thuật");
    expect(htmlBi).toContain("Kiểm tra theo SOP");
    expect(htmlBi).toContain("Đạt yêu cầu về cảm quan và kỹ thuật theo TCCS 222:2024/ABTLH");
    expect(htmlBi).toContain("ĐẠT (PASS)");
    expect(htmlBi).toContain("/signatures/qc/chukykieumi.png");
    expect(htmlBi).toContain("/signatures/qc/chukythaotrinh.png");
    // Internal lab numbers must NOT leak on COA in default TCCS_CONFORMANCE mode
    expect(htmlBi).not.toContain("7.218");
    expect(htmlBi).not.toContain("24.391");

    // Pure Vietnamese export
    const htmlVi = buildCoaCertificateHtml(sampleCoa, null, "VI");
    expect(htmlVi).toContain("PHIẾU PHÂN TÍCH KẾT QUẢ KIỂM NGHIỆM THÀNH PHẨM");
    expect(htmlVi).not.toContain("Product Name:");
    expect(htmlVi).toContain("Cảm quan và kỹ thuật");
    expect(htmlVi).toContain("7 Bộ");
    expect(htmlVi).toContain("12 tháng");

    // Pure English export
    const modelEn = prepareCoaCertificateModel(sampleCoa, null, "EN");
    expect(modelEn.batchSize).toBe("7 Kits");
    const htmlEn = buildCoaCertificateHtml(sampleCoa, null, "EN");
    expect(htmlEn).toContain("CERTIFICATE OF ANALYSIS (COA)");
    expect(htmlEn).toContain("Appearance and Technical Specifications");
    expect(htmlEn).toContain("Tested according to SOP");
    expect(htmlEn).toContain("Conforms to appearance and technical specifications per TCCS 222:2024/ABTLH");
    expect(htmlEn).toContain("12 months");
    expect(htmlEn).toContain("7 Kits");
    expect(htmlEn).not.toContain("Cảm quan và kỹ thuật");
  });

  it("5. Persists dual template config + staff signatures in DB, enriches coaForTest & issues TCCS_CONFORMANCE COA without mutating append-only history", async () => {
    const site = await makeSite();
    const product = await makeItem(site, { storage_temp: "RT" });
    const lot = await stockedLot(site, product.id, 12, "2027-12-31");

    const analyst = await createUser("Lâm Kiều Mi", PIN);
    const reviewer = await createUser("Phan Thị Thảo Trinh", PIN);
    await grant(analyst, ["qms.qc.view", "qms.qc.analyze", "qms.spec.manage", "qms.spec.approve"]);
    await grant(reviewer, ["qms.qc.view", "qms.qc.review", "qms.spec.approve", "kit.view"]);

    // 5a. Save template config with custom signature data URI and ensure javascript: URLs are stripped
    const customConfig = structuredClone(DEFAULT_QC_FORMS_CONFIG);
    customConfig.coa.default_lang = "EN";
    customConfig.staff_signatures.push(
      {
        id: "nv-custom-png",
        emp_code: "NV.QC99",
        full_name: "Test Custom PNG",
        title_vi: "NHÂN VIÊN QC",
        title_en: "QC Analyst",
        role: "ANALYST",
        signature_url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        aliases: [],
      },
      {
        id: "nv-xss",
        emp_code: "NV.XSS",
        full_name: "Evil Script",
        title_vi: "XSS",
        title_en: "XSS",
        role: "ANALYST",
        signature_url: "javascript:alert(1)",
        aliases: [],
      }
    );

    await withTransaction((tx) =>
      saveCoaTemplateConfig(tx, reviewer, {
        results_display_mode: "TCCS_CONFORMANCE",
        qc_forms_config: customConfig,
      })
    );

    const loadedCfg = await withTransaction((tx) => loadQcFormsConfig(tx));
    expect(loadedCfg.qcFormsConfig.coa.results_mode).toBe("TCCS_CONFORMANCE");
    expect(loadedCfg.qcFormsConfig.coa.default_lang).toBe("EN");
    expect(loadedCfg.qcFormsConfig.staff_signatures.some((s) => s.emp_code === "NV-ABT-066")).toBe(true);
    expect(loadedCfg.qcFormsConfig.staff_signatures.some((s) => s.emp_code === "NV.QC99")).toBe(true);
    expect(loadedCfg.qcFormsConfig.staff_signatures.some((s) => s.emp_code === "NV.XSS")).toBe(false);

    // 5b. Create BOM with tccs_code & Production Order linked to lot, plus Effective QC Spec & Reviewed Test
    const uid = uniq();
    await withTransaction(async (tx) => {
      const bom = (
        await tx.query(
          `INSERT INTO kit.bom (code, org_unit_id, product_item_id, name, base_uom, status, tccs_code, specification, storage_condition, shelf_life_months)
           VALUES ($1, $2, $3, $4, $5, 'EFFECTIVE', 'TCCS 222:2024/ABTLH', '25 tests', '15-25 °C', 12)
           RETURNING id`,
          [`BOM-QCTPL-${uid}`, site.dept, product.id, `BOM ${uid}`, product.base_uom]
        )
      ).rows[0];
      const routing = (
        await tx.query(
          `INSERT INTO kit.routing (code, org_unit_id, product_item_id, name, status)
           VALUES ($1, $2, $3, $4, 'EFFECTIVE') RETURNING id`,
          [`RT-QCTPL-${uid}`, site.dept, product.id, `Routing ${uid}`]
        )
      ).rows[0];
      await tx.query(
        `INSERT INTO kit.production_order
           (code, org_unit_id, product_item_id, bom_id, routing_id, warehouse_id, planned_qty, good_qty, uom, lot_id, mfg_date, expiry_date, status)
         VALUES ($1, $2, $3, $4, $5, $6, 12, 12, $7, $8, '2026-11-14', '2027-11-14', 'COMPLETED')`,
        [`PO-26-0937-${uid}`, site.dept, product.id, bom.id, routing.id, site.warehouse, product.base_uom, lot.id]
      );
    });

    const spec = await withTransaction((tx) =>
      createSpecDraft(tx, analyst, {
        name: `Spec TCCS ${uid}`,
        applies_to: "ITEM",
        item_id: product.id,
        parameters: [
          { name: "pH chuẩn", method: "Đo pH (SOP-QC)", value_type: "NUMERIC", lower_limit: 7.0, upper_limit: 7.5, unit: "pH" },
        ],
      })
    );
    await act(specMachine, reviewer, spec.id, "approve", signed);

    const test = await withTransaction((tx) =>
      createQcTest(tx, analyst, { entity_type: "LOT", entity_id: lot.id, spec_id: spec.id, test_kind: "FQC" })
    );
    await act(qcTestMachine, analyst, test.id, "start");
    const params = (
      await getFactoryPool().query("SELECT id FROM qms.qc_spec_parameter WHERE spec_id = $1 ORDER BY seq", [spec.id])
    ).rows;
    await withTransaction((tx) =>
      saveResults(tx, analyst, test.id, { results: [{ parameter_id: params[0].id, value_numeric: 7.25 }] })
    );
    await act(qcTestMachine, analyst, test.id, "submit_results");
    await act(qcTestMachine, reviewer, test.id, "review", signed);

    // 5c. Issue COA and inspect coaForTest & listQualityRecords
    const coaReq = { test_id: test.id, ...signed };
    const issued = await withTransaction((tx) =>
      issueCoaFromQcTest(tx, reviewer, coaReq, { signerAuthenticated: true })
    );
    expect(issued.coa.qc_results_snapshot).toHaveLength(1);
    expect(issued.coa.qc_results_snapshot[0].parameter_name).toBe("Cảm quan và kỹ thuật");
    expect(issued.coa.qc_results_snapshot[0].spec_limit).toContain("TCCS 222:2024/ABTLH");

    // 5c-bis. Issue COA on an OEM lot with template_key + manual custom_fields and verify DB persistence
    const oemLot = await stockedLot(site, product.id, 10, "2027-12-31");
    const oemTest = await withTransaction((tx) =>
      createQcTest(tx, analyst, { entity_type: "LOT", entity_id: oemLot.id, spec_id: spec.id, test_kind: "FQC" })
    );
    await act(qcTestMachine, analyst, oemTest.id, "start");
    await withTransaction((tx) =>
      saveResults(tx, analyst, oemTest.id, { results: [{ parameter_id: params[0].id, value_numeric: 7.2 }] })
    );
    await act(qcTestMachine, analyst, oemTest.id, "submit_results");
    await act(qcTestMachine, reviewer, oemTest.id, "review", signed);

    const oemIssued = await withTransaction((tx) =>
      issueCoaFromQcTest(
        tx,
        reviewer,
        {
          test_id: oemTest.id,
          template_key: "OEM_HN",
          custom_fields: { contract_no: "09/2026/HĐGC-HN", oem_partner: "Đối tác HN" },
          ...signed,
        },
        { signerAuthenticated: true }
      )
    );
    expect(oemIssued.coa.template_key).toBe("OEM_HN");
    expect(oemIssued.coa.custom_fields).toEqual({
      contract_no: "09/2026/HĐGC-HN",
      oem_partner: "Đối tác HN",
    });

    // 5c-ter. Clicking "Cấp COA" again with nothing new must not append a revision (was: one -R per click)
    const reissue = (cf: Record<string, string>) =>
      withTransaction((tx) =>
        issueCoaFromQcTest(tx, reviewer, { test_id: oemTest.id, template_key: "OEM_HN", custom_fields: cf, ...signed }, { signerAuthenticated: true })
      );
    const coaCount = async () =>
      (await getFactoryPool().query("SELECT count(*)::int AS n FROM kit.coa_certificate WHERE lot_id = $1", [oemLot.id])).rows[0].n;
    const before = await coaCount(); // review may already have auto-issued v1, then OEM_HN appended -R2
    expect((await reissue({ contract_no: "09/2026/HĐGC-HN", oem_partner: "Đối tác HN" })).already_issued).toBe(true);
    expect((await reissue({ oem_partner: " Đối tác HN " })).already_issued).toBe(true);
    expect(await coaCount()).toBe(before);

    // A real change still appends a revision, audited under the same entity type as the issue
    const amended = await reissue({ oem_partner: "Đối tác HN mới" });
    expect(amended.already_issued).toBe(false);
    expect(amended.coa.custom_fields).toMatchObject({ contract_no: "09/2026/HĐGC-HN", oem_partner: "Đối tác HN mới" });
    expect(await coaCount()).toBe(before + 1);
    const amendAudit = (
      await getFactoryPool().query("SELECT entity_type FROM core.audit_log WHERE action = 'amend_coa_append_only' AND entity_id = $1", [
        String(amended.coa.id),
      ])
    ).rows;
    expect(amendAudit).toEqual([{ entity_type: "coa_certificate" }]);

    await expect(
      getFactoryPool().query("UPDATE kit.coa_certificate SET qc_summary = 'tampered' WHERE id = $1", [issued.coa.id])
    ).rejects.toThrow();

    const reportPayload = await withTransaction((tx) => coaForTest(tx, reviewer, test.id));
    expect(reportPayload.lot?.tccs_code).toBe("TCCS 222:2024/ABTLH");
    expect(reportPayload.lot?.order_code).toBe(`PO-26-0937-${uid}`);
    expect(reportPayload.qc_forms_config?.coa?.default_lang).toBe("EN");

    const quality = await withTransaction((tx) => listQualityRecords(tx, reviewer));
    expect(quality.qc_forms_config?.coa?.results_mode).toBe("TCCS_CONFORMANCE");

    // 5d. Restore clean default config in test DB
    await withTransaction((tx) =>
      saveCoaTemplateConfig(tx, reviewer, {
        results_display_mode: "TCCS_CONFORMANCE",
        qc_forms_config: DEFAULT_QC_FORMS_CONFIG,
      })
    );
  });

  it("6. Supports 9 specialized COA templates (Standard, OEM HN/TBR/Celltek/Medi/Metalab, Self-Prep, Positive Control, Raw Material) with auto-suggestion & manual custom fields", () => {
    const cfg = normalizeQcFormsConfig(null, null);
    expect(cfg.coa_templates).toHaveLength(9);
    expect(cfg.coa_templates.map((t) => t.key)).toEqual([
      "STANDARD",
      "OEM_HN",
      "OEM_TBR",
      "OEM_CELLTEK",
      "OEM_MEDI",
      "OEM_METALAB",
      "SELF_PREP",
      "POSITIVE_CONTROL",
      "RAW_MATERIAL",
    ]);
    expect(DEFAULT_COA_TEMPLATES).toHaveLength(9);

    // Auto-suggestion by product prefix, item_type, OEM partner, and test_kind
    expect(suggestCoaTemplateKey(cfg, { item_code: "SOL-TEAA-01M", item_type: "SEMI_FINISHED" })).toBe("SELF_PREP");
    expect(suggestCoaTemplateKey(cfg, { item_code: "PC-CTRL-01", item_name: "Chứng dương chuẩn" })).toBe("POSITIVE_CONTROL");
    expect(suggestCoaTemplateKey(cfg, { item_code: "CHEM-TRIS", item_type: "REAGENT", test_kind: "IQC" })).toBe("RAW_MATERIAL");
    expect(suggestCoaTemplateKey(cfg, { item_code: "SQH-001", item_name: "Kit gia công Celltek", item_type: "FINISHED_KIT" })).toBe("OEM_CELLTEK");
    expect(suggestCoaTemplateKey(cfg, { item_code: "SQH-001", item_type: "FINISHED_KIT", test_kind: "FQC" })).toBe("STANDARD");

    // 6a. OEM template renders OEM Contract No. & custom OEM conclusion text
    const oemModel = prepareCoaCertificateModel(
      {
        code: "COA-OEM-01",
        product_code: "OEM-CTK-01",
        product_name: "Kit OEM Celltek",
        lot_code: "B261101",
        mfg_date: "2026-11-01",
        expiry_date: "2027-11-01",
        good_qty: 50,
        uom: "KIT",
        tccs_code: "TCCS 09:2025/ABTLH",
        template_key: "OEM_CELLTEK",
        custom_fields: { contract_no: "08/2026/HĐGC-CELLTEK", oem_partner: "Công ty Celltek" },
        qc_results_snapshot: [],
      },
      cfg,
      "VI"
    );
    expect(oemModel.formCode).toBe("BM-QC-COA-OEM-CTK");
    expect(oemModel.contractNo).toBe("08/2026/HĐGC-CELLTEK");
    expect(oemModel.conclusionBody).toContain("Celltek");
    const oemHtml = buildCoaCertificateHtml(
      {
        code: "COA-OEM-01",
        product_code: "OEM-CTK-01",
        product_name: "Kit OEM Celltek",
        lot_code: "B261101",
        template_key: "OEM_CELLTEK",
        custom_fields: { contract_no: "08/2026/HĐGC-CELLTEK", oem_partner: "Công ty Celltek" },
      },
      cfg,
      "VI"
    );
    expect(oemHtml).toContain("08/2026/HĐGC-CELLTEK");
    expect(oemHtml).toContain("Số hợp đồng gia công:");

    // 6b. Self-prepared template hides TCCS and displays Volume, Concentration & Sequence
    const selfPrepModel = prepareCoaCertificateModel(
      {
        code: "COA-PREP-01",
        product_code: "SOL-TEAA-01M",
        product_name: "Dung dịch đệm 0.1M TEAA pH 7.0",
        lot_code: "P261101",
        tccs_code: "SHOULD-BE-HIDDEN",
        template_key: "SELF_PREP",
        custom_fields: { volume: "500 mL", concentration: "0.1 M", sequence: "ATCGATCG53" },
        qc_results_snapshot: [],
      },
      cfg,
      "VI"
    );
    expect(selfPrepModel.hideTccs).toBe(true);
    expect(selfPrepModel.volumeText).toBe("500 mL");
    expect(selfPrepModel.concentrationText).toBe("0.1 M");
    expect(selfPrepModel.sequenceText).toBe("ATCGATCG53");
    const selfPrepHtml = buildCoaCertificateHtml(
      {
        code: "COA-PREP-01",
        product_code: "SOL-TEAA-01M",
        product_name: "Dung dịch đệm 0.1M TEAA pH 7.0",
        lot_code: "P261101",
        tccs_code: "SHOULD-BE-HIDDEN",
        template_key: "SELF_PREP",
        custom_fields: { volume: "500 mL", concentration: "0.1 M", sequence: "ATCGATCG53" },
        qc_results_snapshot: [
          {
            seq: 1,
            source: "COA_TCCS",
            parameter_name: "Cảm quan và kỹ thuật",
            method: "Kiểm tra theo SOP",
            spec_limit: "Đạt yêu cầu về cảm quan và kỹ thuật theo —",
            observed_value: "ĐẠT (PASS)",
            passed: true,
          },
        ],
      },
      cfg,
      "VI"
    );
    expect(selfPrepHtml).not.toContain("SHOULD-BE-HIDDEN");
    expect(selfPrepHtml).not.toContain("theo —");
    expect(selfPrepHtml).toContain("Đánh giá cảm quan");
    expect(selfPrepHtml).toContain("Đạt yêu cầu về cảm quan");
    expect(selfPrepHtml).toContain("500 mL");
    expect(selfPrepHtml).toContain("0.1 M");
    expect(selfPrepHtml).toContain("ATCGATCG53");

    // 6c. Positive Control template shows Kit TCCS, Volume, Concentration & Standard Ct
    const pcHtml = buildCoaCertificateHtml(
      {
        code: "COA-PC-01",
        product_code: "PC-001",
        product_name: "Chứng dương tổng hợp",
        lot_code: "PC261101",
        template_key: "POSITIVE_CONTROL",
        custom_fields: {
          volume: "100 µL",
          concentration: "10^4 copies/µL",
          ct_standard: "Ct 26.5 ± 1.5",
          kit_tccs_code: "TCCS 15:2025/ABTLH",
        },
      },
      cfg,
      "VI"
    );
    expect(pcHtml).toContain("10<sup>4</sup> copies/µL");
    expect(pcHtml).toContain("Ct 26.5 ± 1.5");
    expect(pcHtml).toContain("TCCS 15:2025/ABTLH");

    // 6d. Raw Material template (1 material lot - 1 COA)
    const rmTpl = resolveCoaTemplate(cfg, "RAW_MATERIAL");
    expect(rmTpl.show_raw_material_lot).toBe(true);
    expect(rmTpl.hide_tccs).toBe(true);

    // 6e. Kit Demo (10 test) overrides BOM specification "25 tests/hộp" -> "10 tests/hộp" (and "10 tests/Box" in EN)
    const demoModelVi = prepareCoaCertificateModel(
      {
        code: "COA-DEMO-01",
        product_code: "CT-009",
        product_name: "Bộ IVD dụng cụ thu và xử lý mẫu",
        lot_code: "B2612203",
        order_code: "MO2612-0127",
        tccs_code: "TCCS-CELLTEK/CT-009",
        bom_specification: "25 tests/hộp",
        tests_per_kit: 25,
        is_demo: true,
        demo_specification: "10 test",
        revision_no: 1,
      },
      cfg,
      "BI"
    );
    expect(demoModelVi.presentation).toBe("10 tests/hộp");
    expect(demoModelVi.orderNo).toBe("MO2612-0127");
    expect(demoModelVi.standardCode).toBe("TCCS-CELLTEK/CT-009");

    const demoModelEn = prepareCoaCertificateModel(
      {
        code: "COA-DEMO-01-R2",
        product_code: "CT-009",
        product_name: "Bộ IVD dụng cụ thu và xử lý mẫu",
        lot_code: "B2612203",
        bom_specification: "25 tests/hộp",
        tests_per_kit: 10,
        revision_no: 2,
      },
      cfg,
      "EN"
    );
    expect(demoModelEn.presentation).toBe("10 tests/Box");
  });
});

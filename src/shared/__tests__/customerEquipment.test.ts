import { describe, expect, it } from "vitest";
import { addMonthsIso, devicesAfterVisit, groupByCustomer, maintenanceState, toIsoDate, type ServiceVisit } from "../customerEquipment";

const dev = (id: string, hospitalName: string) => ({ id, hospitalName, status: "CAN_BAO_TRI", maintenanceIntervalMonths: 6, lastMaintenanceDate: "1/6/2026", nextMaintenanceDate: "1/12/2026" });

describe("equipment by customer", () => {
  it("groups the same customer typed differently, and keeps customers that only have records", () => {
    const g = groupByCustomer([dev("1", "BV Chợ Rẫy"), dev("2", " bv  chợ rẫy "), dev("3", "")], [{ hospitalName: "Viện Pasteur" }]);
    expect(g.map((x) => [x.name, x.devices.length, x.records.length])).toEqual([["BV Chợ Rẫy", 2, 0], ["Viện Pasteur", 0, 1], ["Chưa ghi khách hàng", 1, 0]]);
  });
  it("reads dates and says which maintenance is due", () => {
    expect(toIsoDate("5/12/2026")).toBe("2026-12-05");
    expect(toIsoDate("2026-12-05")).toBe("2026-12-05");
    expect(toIsoDate("31/2/2026")).toBeNull();
    expect(addMonthsIso("2026-08-31", 6)).toBe("2027-02-28");
    const at = (d: string) => maintenanceState(d, "2026-12-11");
    expect([at("10/12/2026"), at("11/12/2026"), at("10/1/2027"), at("11/1/2027"), at("?")]).toEqual(["OVERDUE", "SOON", "SOON", "OK", "UNKNOWN"]);
  });
  it("a finished visit updates each machine by its own result", () => {
    const visit = { type: "BAO_TRI", machines: [{ deviceId: "1", result: "OK" }, { deviceId: "2", result: "FAILED" }] } as unknown as ServiceVisit;
    const out = devicesAfterVisit([dev("1", "A"), dev("2", "A"), dev("3", "A")], visit, "2026-12-11");
    expect(out.map((d) => [d.status, d.nextMaintenanceDate])).toEqual([["HOAT_DONG_TOT", "11/6/2027"], ["DANG_CO_SU_CO", "1/12/2026"], ["CAN_BAO_TRI", "1/12/2026"]]);
    expect(devicesAfterVisit([dev("1", "A")], { ...visit, type: "HIEU_CHUAN" }, "2026-12-11")[0].nextMaintenanceDate).toBe("1/12/2026");
  });
});

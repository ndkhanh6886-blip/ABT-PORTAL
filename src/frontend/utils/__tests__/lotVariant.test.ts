import { describe, expect, it } from "vitest";
import { lineVariantLabel, matchLotVariant, parseLotVariant } from "../lotVariant";

describe("parseLotVariant", () => {
  it("reads extraction accessory suffixes, including dotted ones and demo tails", () => {
    expect(parseLotVariant("B2611001.B32").accessoryVariant).toBe("B32");
    expect(parseLotVariant("b2611001.b32.dm25").accessoryVariant).toBe("B32");
    expect(parseLotVariant("B2611001.T6.2").accessoryVariant).toBe("T6.2");
    expect(parseLotVariant("B2611001.KF").accessoryVariant).toBe("KF");
    expect(parseLotVariant("B2611182").accessoryVariant).toBeNull();
  });

  it("reads qPCR supply forms without mistaking tube codes for accessory variants", () => {
    expect(parseLotVariant("B2611001.C.IC.T02")).toEqual({ accessoryVariant: null, supplyForm: "SPLIT_WITH_IC" });
    expect(parseLotVariant("B2611001.C.T02").supplyForm).toBe("SPLIT_NO_IC");
    expect(parseLotVariant("B2611001.IC.S01").supplyForm).toBe("NO_SPLIT_WITH_IC");
    expect(parseLotVariant("B2611001.T02")).toEqual({ accessoryVariant: null, supplyForm: "NO_SPLIT_NO_IC" });
    expect(parseLotVariant("B2611001").supplyForm).toBeNull();
  });
});

describe("matchLotVariant", () => {
  const b32Line = { accessory_set: "HI.A:B32" };

  it("matches an extraction lot carrying the ordered accessory set", () => {
    expect(matchLotVariant(b32Line, { lot_code: "B2611001.B32" }).status).toBe("MATCH");
    // Production order is authoritative even when the lot code has no suffix.
    expect(matchLotVariant(b32Line, { lot_code: "B2611001", accessory_set: "HI.A:B32" }).status).toBe("MATCH");
  });

  it("flags main-code lots and other accessory sets for a B32 line (the reported HI-612.A(B32) case)", () => {
    const plain = matchLotVariant(b32Line, { lot_code: "B2611182" });
    expect(plain.status).toBe("MISMATCH");
    expect(plain.message).toMatch(/lô mã chính/);
    const other = matchLotVariant(b32Line, { lot_code: "B2610238.B" });
    expect(other.status).toBe("MISMATCH");
    expect(other.actual).toBe("Mã phụ B");
    expect(matchLotVariant(b32Line, { lot_code: "B2610238.B32", accessory_set: "HI.A:T32" }).status).toBe("MISMATCH");
  });

  it("compares qPCR supply forms and reports unknown when the lot carries none", () => {
    const line = { supply_form: "SPLIT_WITH_IC" };
    expect(matchLotVariant(line, { lot_code: "B2611001.C.IC.T02" }).status).toBe("MATCH");
    expect(matchLotVariant(line, { lot_code: "B2611001.T02" }).status).toBe("MISMATCH");
    expect(matchLotVariant(line, { lot_code: "B2611001", supply_form: "SPLIT_WITH_IC" }).status).toBe("MATCH");
    expect(matchLotVariant(line, { lot_code: "B2611001" }).status).toBe("UNKNOWN");
  });

  it("does not apply to lines without a variant", () => {
    expect(matchLotVariant({}, { lot_code: "B2611001.B32" }).status).toBe("NOT_APPLICABLE");
    expect(lineVariantLabel({})).toBeNull();
    expect(lineVariantLabel(b32Line)).toBe("Mã phụ B32");
    expect(lineVariantLabel({ supply_form: "SPLIT_NO_IC" })).toBe("chia sẵn, không IC");
  });
});

import { factoryRoute, idempotent } from "@/factory/http";
import { intakeDevices, listDeviceIntakes } from "@/factory/device/stockIntake";

export const GET = factoryRoute((tx, { actor }) => listDeviceIntakes(tx, actor));

export const POST = factoryRoute((tx, ctx) =>
  idempotent(tx, ctx, "POST /api/factory/device/stock-intake", () => intakeDevices(tx, ctx.actor, ctx.body))
);

import { factoryRoute, idempotent } from "@/factory/http";
import { listShipments, postShipment } from "@/factory/intake/shipments";

export const GET = factoryRoute((tx, { actor, url }) =>
  listShipments(tx, actor, {
    orderId: url.searchParams.get("order_id"),
    status: url.searchParams.get("status"),
    moduleKey: url.searchParams.get("module_key"),
  })
);

export const POST = factoryRoute((tx, ctx) => idempotent(tx, ctx, "intake.shipments.create", () => postShipment(tx, ctx.actor, ctx.body)));

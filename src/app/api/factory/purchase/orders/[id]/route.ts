import { allowedActionsFor, factoryRoute } from "@/factory/http";
import { getOrder, poMachine, updateOrderTracking } from "@/factory/purchase/orders";

export const GET = factoryRoute(async (tx, { actor, params }) => {
  const po = await getOrder(tx, actor, params.id);
  return { ...po, actions: await allowedActionsFor(tx, poMachine, actor, po) };
});

export const PATCH = factoryRoute(async (tx, { actor, params, body }) => {
  const po = await updateOrderTracking(tx, actor, params.id, body);
  return { ...po, actions: await allowedActionsFor(tx, poMachine, actor, po) };
});

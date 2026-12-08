import { factoryRoute } from "@/factory/http";
import { getBatch, reconcileMissingBatchReagents } from "@/factory/oligo/batchQueries";

export const GET = factoryRoute((tx, { actor, params }) => getBatch(tx, actor, params.id));
export const POST = factoryRoute((tx, { actor, params, body }) =>
  reconcileMissingBatchReagents(tx, actor, params.id, body)
);

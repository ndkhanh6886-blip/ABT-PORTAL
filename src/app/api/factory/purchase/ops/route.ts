import { factoryRoute } from "@/factory/http";
import { invalid } from "@/factory/core/errors";
import {
  createDirectReplenishmentPo,
  dispatchPrLineToOligo,
  dispatchPrLineToProduction,
  fastTrackApprovePr,
  fulfillPrLineFromCentralHub,
  getSupplyChainOverview,
  updateSupplierAsl,
} from "@/factory/purchase/supplyChainOps";
import { issueInternalSupply, listInternalSupply, receiveInternalSupply } from "@/factory/purchase/internalSupply";

export const GET = factoryRoute((tx, { actor, url }) =>
  url.searchParams.get("view") === "internal_supply" ? listInternalSupply(tx, actor) : getSupplyChainOverview(tx, actor)
);

export const POST = factoryRoute(async (tx, { actor, body: rawBody }) => {
  const body = (rawBody ?? {}) as Record<string, any>;
  const op = String(body.op ?? "");
  switch (op) {
    case "fulfill_from_hub":
    case "fulfill_from_branch":
      return fulfillPrLineFromCentralHub(tx, actor, body);
    case "dispatch_pr_line_to_production":
      return dispatchPrLineToProduction(tx, actor, body);
    case "dispatch_pr_line_to_oligo":
    case "dispatch_pr_lines_to_oligo":
      return dispatchPrLineToOligo(tx, actor, body);
    case "fast_track_approve_pr":
      return fastTrackApprovePr(tx, actor, body);
    case "create_direct_replenish_po":
      return createDirectReplenishmentPo(tx, actor, body);
    case "receive_internal_supply":
      return receiveInternalSupply(tx, actor, body);
    case "issue_internal_supply":
      return issueInternalSupply(tx, actor, body);
    case "update_supplier_asl":
      return updateSupplierAsl(tx, actor, body);
    default:
      throw invalid(`Thao tác cung ứng không hợp lệ: ${op}`);
  }
});

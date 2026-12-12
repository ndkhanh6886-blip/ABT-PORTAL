import { factoryRoute, queryObject } from "@/factory/http";
import { stockMovementLines, stockMovementSummary } from "@/factory/inv/reports";

/** GET ?kind=summary (Nhập – Xuất – Tồn) | in | out (chi tiết dòng nhập / xuất) &from=&to=&warehouse_id=&item_type=&q=&by_lot= */
export const GET = factoryRoute((tx, { actor, url }) => {
  const q = queryObject(url);
  const kind = q.kind ?? "summary";
  return kind === "in" || kind === "out" ? stockMovementLines(tx, actor, { ...q, direction: kind.toUpperCase() }) : stockMovementSummary(tx, actor, q);
});

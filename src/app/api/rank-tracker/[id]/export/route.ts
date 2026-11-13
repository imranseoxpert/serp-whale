import { handler, csvResponse } from "@/lib/api";
import { exportCsv, getTracker } from "@/lib/tools/rank-tracker";
import { toCsv } from "@/lib/util";
export const GET = handler(async (_req, { params }) => { const id = Number(params.id); const t = getTracker(id); return csvResponse(toCsv(exportCsv(id)), `${t?.name ?? "rank-tracker"}.csv`); });

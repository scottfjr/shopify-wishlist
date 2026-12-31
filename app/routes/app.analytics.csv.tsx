import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import {
  readAnalyticsSnapshot,
  snapshotCsv,
} from "../lib/analytics-snapshot.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const snapshot = await readAnalyticsSnapshot(admin);
  if (!snapshot || snapshot === "unreadable") {
    return new Response("snapshot unavailable", { status: 404 });
  }
  return new Response(snapshotCsv(snapshot), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": "attachment; filename=saved-items-counts.csv",
    },
  });
};

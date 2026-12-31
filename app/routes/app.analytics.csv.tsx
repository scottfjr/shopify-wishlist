import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  const url = new URL(request.url);
  const market = url.searchParams.get("market");
  return redirect(
    market
      ? `/app/saved-products/csv?market=${encodeURIComponent(market)}`
      : "/app/saved-products/csv",
  );
};

import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleBackInStockRequest } from "../lib/klaviyo-back-in-stock.server";
import { adminFromShop } from "../lib/saved-items-proxy.server";

async function backInStock(request: Request) {
  return handleBackInStockRequest(
    request,
    process.env.SHOPIFY_API_SECRET,
    adminFromShop,
  );
}

export const loader = async ({ request }: LoaderFunctionArgs) =>
  backInStock(request);

export const action = async ({ request }: ActionFunctionArgs) =>
  backInStock(request);

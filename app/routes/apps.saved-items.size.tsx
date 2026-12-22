import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  adminFromShop,
  handleSizeRequest,
} from "../lib/saved-items-proxy.server";

async function size(request: Request) {
  return handleSizeRequest(
    request,
    process.env.SHOPIFY_API_SECRET,
    adminFromShop,
  );
}

export const loader = async ({ request }: LoaderFunctionArgs) => size(request);

export const action = async ({ request }: ActionFunctionArgs) => size(request);

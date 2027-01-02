import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  adminFromShop,
  handleRemoveManyRequest,
} from "../lib/saved-items-proxy.server";

async function removeMany(request: Request) {
  return handleRemoveManyRequest(
    request,
    process.env.SHOPIFY_API_SECRET,
    adminFromShop,
  );
}

export const loader = async ({ request }: LoaderFunctionArgs) =>
  removeMany(request);

export const action = async ({ request }: ActionFunctionArgs) =>
  removeMany(request);

import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  adminFromShop,
  handleMovedToBagRequest,
} from "../lib/saved-items-proxy.server";

async function movedToBag(request: Request) {
  return handleMovedToBagRequest(
    request,
    process.env.SHOPIFY_API_SECRET,
    adminFromShop,
  );
}

export const loader = async ({ request }: LoaderFunctionArgs) =>
  movedToBag(request);

export const action = async ({ request }: ActionFunctionArgs) =>
  movedToBag(request);

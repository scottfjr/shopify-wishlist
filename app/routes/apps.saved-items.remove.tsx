import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  adminFromShop,
  handleRemoveRequest,
} from "../lib/saved-items-proxy.server";

async function remove(request: Request) {
  return handleRemoveRequest(
    request,
    process.env.SHOPIFY_API_SECRET,
    adminFromShop,
  );
}

export const loader = async ({ request }: LoaderFunctionArgs) =>
  remove(request);

export const action = async ({ request }: ActionFunctionArgs) =>
  remove(request);

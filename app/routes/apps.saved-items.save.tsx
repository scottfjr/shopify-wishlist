import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  adminFromShop,
  handleSaveRequest,
} from "../lib/saved-items-proxy.server";

async function save(request: Request) {
  return handleSaveRequest(
    request,
    process.env.SHOPIFY_API_SECRET,
    adminFromShop,
  );
}

export const loader = async ({ request }: LoaderFunctionArgs) => save(request);

export const action = async ({ request }: ActionFunctionArgs) => save(request);

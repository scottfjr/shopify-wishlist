import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  adminFromShop,
  handleMergeRequest,
} from "../lib/saved-items-proxy.server";

async function merge(request: Request) {
  return handleMergeRequest(
    request,
    process.env.SHOPIFY_API_SECRET,
    adminFromShop,
  );
}

export const loader = async ({ request }: LoaderFunctionArgs) => merge(request);

export const action = async ({ request }: ActionFunctionArgs) => merge(request);

import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { redirect } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { handleAdminExpiryAction } from "../lib/admin-expiry.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return redirect("/app/settings");
};

export const action = async (args: ActionFunctionArgs) =>
  handleAdminExpiryAction(args);

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};

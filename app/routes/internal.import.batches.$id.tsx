import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleImportRead } from "../lib/import-routes.server";

export const loader = async ({ request, params }: LoaderFunctionArgs) =>
  handleImportRead(request, params.id ?? "");

export const action = async ({ request, params }: ActionFunctionArgs) =>
  handleImportRead(request, params.id ?? "");

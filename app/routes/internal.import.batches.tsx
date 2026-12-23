import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleImportSubmit } from "../lib/import-routes.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleImportSubmit(request);

export const action = async ({ request }: ActionFunctionArgs) =>
  handleImportSubmit(request);

import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleSchedulerExpiry } from "../lib/scheduler-expiry.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleSchedulerExpiry(request);

export const action = async ({ request }: ActionFunctionArgs) =>
  handleSchedulerExpiry(request);

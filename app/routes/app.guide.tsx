import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { PAGE_HEADINGS } from "../lib/admin-presentation";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  const markdown = readFileSync(
    join(process.cwd(), "docs/theme-integration.md"),
    "utf8",
  );
  return { markdown };
};

export default function GuidePage() {
  const { markdown } = useLoaderData<typeof loader>();
  return (
    <s-page heading={PAGE_HEADINGS.guide}>
      <s-section>
        <s-box padding="base">
          <pre style={{ margin: 0, whiteSpace: "pre-wrap" }}>{markdown}</pre>
        </s-box>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};

import {
  COUNTS_TAKEN_LABEL,
  NO_SNAPSHOT_MESSAGE,
  PRODUCT_TABLE_HEADINGS,
  type SnapshotView,
} from "../../lib/admin-presentation";

export function ProductTable({
  heading,
  view,
  emptyMarket,
  unreadableMessage,
}: {
  heading: string;
  view: SnapshotView;
  emptyMarket: boolean;
  unreadableMessage?: string;
}) {
  return (
    <s-section heading={heading} padding="none">
      {view.kind === "none" && (
        <s-box padding="base">
          <s-paragraph>{NO_SNAPSHOT_MESSAGE}</s-paragraph>
        </s-box>
      )}
      {view.kind === "unreadable" && (
        <s-box padding="base">
          <s-paragraph>
            {unreadableMessage ??
              "The last counts snapshot could not be read. No counts are shown."}
          </s-paragraph>
        </s-box>
      )}
      {view.kind === "ready" && (
        <>
          <s-box padding="base">
            <s-paragraph>
              {COUNTS_TAKEN_LABEL} {view.producedAt}.
            </s-paragraph>
            {emptyMarket && (
              <s-paragraph>
                This market has no products in the latest counts snapshot.
              </s-paragraph>
            )}
          </s-box>
          {view.rows.length > 0 && (
            <s-table>
              <s-table-header-row>
                {PRODUCT_TABLE_HEADINGS.map((label) => (
                  <s-table-header
                    key={label}
                    format={label === "Save count" ? "numeric" : "base"}
                  >
                    {label}
                  </s-table-header>
                ))}
              </s-table-header-row>
              <s-table-body>
                {view.rows.map((row) => (
                  <s-table-row key={`${row.marketKey}:${row.productId}`}>
                    <s-table-cell>{row.title}</s-table-cell>
                    <s-table-cell>{row.productId}</s-table-cell>
                    <s-table-cell>{row.count}</s-table-cell>
                    <s-table-cell>{row.availability}</s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          )}
        </>
      )}
    </s-section>
  );
}

import { Form } from "react-router";
import type { MarketOption } from "../../lib/admin-presentation";

export function MarketSelector({
  markets,
  selected,
  unreadable = false,
}: {
  markets: MarketOption[];
  selected: string | null;
  unreadable?: boolean;
}) {
  if (unreadable) {
    return (
      <s-paragraph>
        Markets could not be read. The failure was logged.
      </s-paragraph>
    );
  }
  if (!markets.length) {
    return (
      <s-paragraph>
        No market has a saved-items key yet. Sync markets to create one.
      </s-paragraph>
    );
  }
  return (
    <Form method="get">
      <s-stack direction="inline" gap="base">
        <s-select name="market" label="Market" value={selected ?? ""}>
          {markets.map((market) => (
            <s-option key={market.key} value={market.key}>
              {market.label}
            </s-option>
          ))}
        </s-select>
        <s-button type="submit">Show market</s-button>
      </s-stack>
    </Form>
  );
}

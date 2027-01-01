// Seam for the Klaviyo profile block-list. Brief #14 builds this write only
// after a successful §7g prototype in the test Klaviyo account. Until then
// reconciliation may compute which recorded variants are no longer wanted,
// but this function must not write any Klaviyo profile property.
export async function writeBackInStockBlockList(input: {
  email: string;
  unwantedVariantIds: string[];
}): Promise<void> {
  // The later write needs the email and the unwanted variants. Until §7g
  // succeeds this function accepts them and writes nothing.
  void input.email;
  void input.unwantedVariantIds;
}

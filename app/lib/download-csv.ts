export const SAVED_ITEMS_COUNTS_FILENAME = "saved-items-counts.csv";

// The embedded frame discards an attachment navigation, including one opened
// with target="_blank". Fetch the authenticated CSV route with a fresh App
// Bridge session token and save the body in this browser instead. The token
// stays in the Authorization header.
export async function downloadAuthenticatedCsv(input: {
  href: string;
  token: string;
  fetchImpl?: typeof fetch;
  documentImpl?: Document;
}): Promise<void> {
  if (input.href.includes(input.token)) {
    throw new Error("The CSV download failed.");
  }
  const response = await (input.fetchImpl ?? fetch)(input.href, {
    headers: { Authorization: `Bearer ${input.token}` },
  });
  if (!response.ok) {
    throw new Error("The CSV download failed.");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const doc = input.documentImpl ?? document;
  const anchor = doc.createElement("a");
  anchor.href = url;
  anchor.download = SAVED_ITEMS_COUNTS_FILENAME;
  doc.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

import { adminJson, type AdminGraphqlClient } from "./admin";

const MARKET_LANGUAGES_QUERY = `#graphql
  query SavedItemsMarketLanguages($cursor: String) {
    markets(first: 50, after: $cursor) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        metafield(namespace: "$app", key: "saved_items_key") {
          value
        }
        webPresences(first: 10) {
          nodes {
            defaultLocale {
              locale
            }
            alternateLocales {
              locale
            }
          }
        }
      }
    }
  }
`;

function normalise(locale: string): string {
  return locale.trim();
}

export async function marketEnabledLanguages(
  admin: AdminGraphqlClient,
  marketKey: string,
): Promise<string[] | null> {
  let cursor: string | null = null;
  for (;;) {
    const data: {
      markets: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: Array<{
          metafield: { value: string } | null;
          webPresences: {
            nodes: Array<{
              defaultLocale: { locale: string } | null;
              alternateLocales: Array<{ locale: string }>;
            }>;
          };
        }>;
      };
    } = await adminJson(admin, MARKET_LANGUAGES_QUERY, { cursor });

    for (const market of data.markets.nodes) {
      if (market.metafield?.value !== marketKey) continue;
      const languages = new Set<string>();
      for (const presence of market.webPresences.nodes) {
        if (presence.defaultLocale?.locale) {
          languages.add(normalise(presence.defaultLocale.locale));
        }
        for (const locale of presence.alternateLocales) {
          if (locale.locale) languages.add(normalise(locale.locale));
        }
      }
      return [...languages];
    }

    if (!data.markets.pageInfo.hasNextPage) return null;
    cursor = data.markets.pageInfo.endCursor;
  }
}

export function languageIfEnabled(
  locale: string | null | undefined,
  enabled: string[] | null,
): string | null {
  if (!locale || !enabled) return null;
  const wanted = locale.trim();
  if (!wanted) return null;
  const match = enabled.find(
    (entry) => entry.toLowerCase() === wanted.toLowerCase(),
  );
  return match ?? null;
}

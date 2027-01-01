import { adminJson, type AdminGraphqlClient } from "./admin";

// shopLocales needs read_locales or read_markets_home, which this app does
// not declare. The primary domain's default locale is available on Domain
// without a new scope.
const DEFAULT_LANGUAGE_QUERY = `#graphql
  query ShopDefaultLanguage {
    shop {
      primaryDomain {
        localization {
          defaultLocale
        }
      }
    }
  }
`;

export async function readStoreDefaultLanguage(
  admin: AdminGraphqlClient,
): Promise<string | null> {
  const data = await adminJson<{
    shop: {
      primaryDomain: {
        localization: { defaultLocale: string } | null;
      } | null;
    };
  }>(admin, DEFAULT_LANGUAGE_QUERY);
  const locale = data.shop.primaryDomain?.localization?.defaultLocale?.trim();
  return locale || null;
}

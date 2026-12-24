import { adminJson, type AdminGraphqlClient } from "./admin";

const READ_FAULT = `#graphql
  query KlaviyoConfigurationFault {
    shop {
      metafield(namespace: "$app", key: "klaviyo_configuration_fault") {
        value
      }
    }
  }
`;

const SHOP_ID = `#graphql
  query KlaviyoFaultShop {
    shop { id }
  }
`;

const SET_FAULT = `#graphql
  mutation SetKlaviyoConfigurationFault($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      userErrors { message }
    }
  }
`;

const DELETE_FAULT = `#graphql
  mutation ClearKlaviyoConfigurationFault($metafields: [MetafieldIdentifierInput!]!) {
    metafieldsDelete(metafields: $metafields) {
      userErrors { message }
    }
  }
`;

export async function readConfigurationFault(
  admin: AdminGraphqlClient,
): Promise<string | null> {
  const data = await adminJson<{
    shop: { metafield: { value: string } | null };
  }>(admin, READ_FAULT);
  return data.shop.metafield?.value ?? null;
}

export async function writeConfigurationFault(
  admin: AdminGraphqlClient,
  reason: string,
): Promise<void> {
  const shop = await adminJson<{ shop: { id: string } }>(admin, SHOP_ID);
  await adminJson(admin, SET_FAULT, {
    metafields: [
      {
        ownerId: shop.shop.id,
        namespace: "$app",
        key: "klaviyo_configuration_fault",
        type: "single_line_text_field",
        value: reason,
      },
    ],
  });
}

export async function clearConfigurationFault(
  admin: AdminGraphqlClient,
): Promise<void> {
  const shop = await adminJson<{ shop: { id: string } }>(admin, SHOP_ID);
  await adminJson(admin, DELETE_FAULT, {
    metafields: [
      {
        ownerId: shop.shop.id,
        namespace: "$app",
        key: "klaviyo_configuration_fault",
      },
    ],
  });
}

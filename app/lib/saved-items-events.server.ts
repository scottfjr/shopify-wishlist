import type { AdminGraphqlClient } from "./admin";
import {
  enqueueMovedToBag,
  enqueueProfileSummary,
  enqueueRemovedItem,
  enqueueSavedItem,
  itemFromSave,
  type EnqueueContext,
} from "./klaviyo-enqueue.server";
import type { SavedItem, SavedItemPrice } from "./saved-items.server";

export type SavedItemEvent = {
  productId: string;
  variantId: string | null;
  marketKey: string;
  surface: string;
  priceWhenSaved: SavedItemPrice | null;
};

export async function recordSavedItemSaved(
  admin: AdminGraphqlClient,
  customerId: string,
  event: SavedItemEvent,
  item: SavedItem,
  locale?: string | null,
  sourceOverride?: string,
): Promise<void> {
  const context: EnqueueContext = {
    admin,
    customerId,
    marketKey: event.marketKey,
    locale,
    languageSource: "shopper",
  };
  await enqueueSavedItem(context, item, { sourceOverride });
}

export async function recordSavedItemRemoved(
  admin: AdminGraphqlClient,
  customerId: string,
  event: SavedItemEvent,
  item: SavedItem,
  locale?: string | null,
): Promise<void> {
  await enqueueRemovedItem(
    {
      admin,
      customerId,
      marketKey: event.marketKey,
      locale,
      languageSource: "shopper",
    },
    item,
    "shopper",
  );
}

export async function recordSavedItemsRemoved(
  admin: AdminGraphqlClient,
  customerId: string,
  marketKey: string,
  items: SavedItem[],
  occurredAt: string,
  locale?: string | null,
): Promise<void> {
  const context: EnqueueContext = {
    admin,
    customerId,
    marketKey,
    locale,
    languageSource: "shopper",
  };
  for (const item of items) {
    await enqueueRemovedItem(context, item, "shopper", {
      occurredAt,
      skipSummary: true,
      titleFromEntry: true,
    });
  }
  if (items.length) {
    await enqueueProfileSummary(context, occurredAt);
  }
}

export async function recordSavedItemRemovedOldest(
  admin: AdminGraphqlClient,
  customerId: string,
  event: SavedItemEvent,
  item: SavedItem,
  locale?: string | null,
): Promise<void> {
  await enqueueRemovedItem(
    {
      admin,
      customerId,
      marketKey: event.marketKey,
      locale,
      languageSource: "shopper",
    },
    item,
    "limit",
  );
}

export async function recordSavedItemMovedToBag(
  admin: AdminGraphqlClient,
  customerId: string,
  item: SavedItem,
  marketKey: string,
  locale?: string | null,
): Promise<void> {
  await enqueueMovedToBag(
    {
      admin,
      customerId,
      marketKey,
      locale,
      languageSource: "shopper",
    },
    item,
  );
}

export { itemFromSave };

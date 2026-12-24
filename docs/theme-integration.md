# Theme integration

This is the complete guide for putting saved-item controls on a
storefront. Switch the embed on once, place the app blocks, and either
add the documented tile markers or set the tile markers in app
settings.

Markers live in the shop settings document, not in the theme editor.
When you switch themes, update those markers on the app Settings
screen. Appearance and labels stay in the theme editor. Cart section
IDs and cart line association stay in the theme editor.

## Enable the embed and place the blocks

1. In the theme editor, switch on **Saved items embed**. It loads on
   every storefront page and renders the page state block: signed-in
   items from the customer record, guest items from device storage.
2. Add the **Save item** app block to the product template.
3. Create a storefront page for saved items, assign a template that
   contains the **Saved items page** app block, and link that page from
   the theme if shoppers should open it from the header. Out-of-stock
   saved items can offer **Notify me**. That form posts only to the
   signed app proxy (`/apps/saved-items/back-in-stock`). The storefront
   never calls Klaviyo. A successful signed-in move to the bag posts
   `/apps/saved-items/moved-to-bag` so the CRM event can be recorded.
   Every storefront request that reaches the app goes only through
   Shopify's signed app proxy (NFR-SEC-04).
4. Add the **Saved items cart** app block to the cart template.

The product-page control needs no theme code change. Tile controls need
either the documented markers below or matching configuration.

## Documented tile markers

A theme that follows this contract gets a save control on every marked
tile when the embed is on, with default configuration and no app
change.

Put these on the tile container, outside the tile's link:

| Marker | Required | Meaning |
|---|---|---|
| `data-saved-items-product` | yes | The Shopify product ID, digits only |
| `data-saved-items-heart` | no | Empty placeholder where the heart should sit. The embed reserves a footprint so adding or toggling the control does not shift the tile, including under theme root font sizes. The default is 96×40 px; `heartFootprintWidth` and `heartFootprintHeight` in app settings change it |
| `data-saved-items-price` | no | Price-when-saved amount, digits and an optional decimal point |
| `data-saved-items-currency` | with price | ISO 4217 currency code, for example `GBP` |
| `data-saved-items-price-max` | no | If present, the marker is a range and price-when-saved is stored as null |
| `data-saved-items-name` | no | Product name used in the control's accessible name |

Displayed price text is never read. A missing price marker, or a range,
stores `pr` as null. Dawn tiles carry no price marker, so on Dawn the
expected price-when-saved for a tile save is null.

The heart sits outside the tile's link. Activating it must not follow
the product URL. When the tile itself sits inside a link, the control
is placed after that link. The embed keeps the recorded association
between that live tile and its control, including across rescans, so
price-when-saved and retirement still follow the tile that owns the
control. If a theme refresh replaces the tile's contents, a control
that is no longer in the document is discarded and a fresh control is
placed in the tile's current slot.

### Stretched-link card

Some cards cover the whole tile with an empty anchor. Placing the
placeholder after that anchor is not enough: the stretched link still
covers the control, and a click opens the product. Put
`data-saved-items-heart` inside the card's content layer, beside the
theme's own interactive controls such as quick add. That layer must
stack above the stretched link, the same way those theme controls
already do.

```html
<article class="product-card" data-saved-items-product="15664162865491">
  <a class="product-card__link" href="/products/example" aria-label="Example product"></a>
  <div class="product-card__content">
    <h3>Example product</h3>
    <button type="button">Quick add</button>
    <span data-saved-items-name>Example product</span>
    <span data-saved-items-heart></span>
  </div>
</article>
```

```css
.product-card { position: relative; }
.product-card__link { position: absolute; inset: 0; z-index: 1; }
.product-card__content { position: relative; z-index: 2; }
```

### Icon in the price row

The Topshop-style tile puts the save control in the copy row below the
image, right-aligned with the price. Keep the documented markers. Set
`heartFootprintWidth` and `heartFootprintHeight` to the icon size, for
example `40` and `40`. Theme CSS can hide the visible label; the
accessible name still uses the product-specific save or remove text.

```html
<article class="product-tile" data-saved-items-product="15664162865491">
  <a href="/products/example"><img src="example.jpg" alt=""></a>
  <div class="product-tile__copy">
    <span data-saved-items-name>Example product</span>
    <span data-saved-items-price="19.99" data-saved-items-currency="GBP">£19.99</span>
    <span data-saved-items-heart></span>
  </div>
</article>
```

```json
{ "heartFootprintWidth": 40, "heartFootprintHeight": 40 }
```

```css
.product-tile__copy { display: flex; align-items: center; gap: 0.5rem; }
.product-tile__copy [data-saved-items-heart] { margin-left: auto; }
.product-tile__copy [data-saved-items-label] {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
.product-tile__copy .saved-items-block__button::before {
  content: "♡";
  font-size: 22px;
  line-height: 40px;
}
.product-tile__copy .saved-items-block__button[aria-pressed="true"]::before {
  content: "♥";
  color: #9b1c1c;
}
```

### Standard tile

```html
<article class="product-tile" data-saved-items-product="15664162865491">
  <a href="/products/example">Example product</a>
  <span data-saved-items-name>Example product</span>
  <span data-saved-items-heart></span>
  <span data-saved-items-price="19.99" data-saved-items-currency="GBP"></span>
</article>
```

### Carousel tile

The same markers apply. Name the carousel in app settings with a
surface rule whose selector matches the carousel container. The save
records that configured name. Headings and other page text are never
used as the surface value.

```html
<section class="recommendations-carousel">
  <article class="product-tile" data-saved-items-product="15664162865491">
    <a href="/products/example">Example product</a>
    <span data-saved-items-name>Example product</span>
    <span data-saved-items-heart></span>
  </article>
</section>
```

```json
{ "value": "recommendations", "selector": ".recommendations-carousel" }
```

## Header count

Add an element with `data-saved-items-count` wherever the theme should
show the saved count, typically in the header. The embed writes the
count into every such element and updates it on save, remove, and
sign-in merge, with no reload. A theme without the marker shows no
count and does not error.

The count is every stored item for the current market. Items hidden on
the saved items page, and items whose catalogue check failed, are
included. That is the same number that counts towards the limit, so it
can be higher than the number of entries the saved items page lists.

```html
<a href="/pages/saved-items">Saved (<span data-saved-items-count></span>)</a>
```

## Configuration fallback

A theme that has not adopted the documented markers can still get tile
controls by setting these values in the shop settings document. Dawn
ships as the default.

| Setting | Dawn / launch default | Used for |
|---|---|---|
| `tileContainerSelector` | `.product-card-wrapper, [data-saved-items-product]` | One product tile |
| `productIdSources` | documented `data-saved-items-product`, then Dawn `CardLink-…-{id}` and `StandardCardNoMediaLink-…-{id}` | Unique product ID on that tile. Each entry is `{ "selector", "attribute", "pattern"? }`. `pattern` is a regular expression; capture group 1 is the product ID |
| `heartPlaceholderSelector` | `[data-saved-items-heart]` | Optional reserved heart slot |
| `heartFootprintWidth` | `96` | Reserved heart width in CSS pixels |
| `heartFootprintHeight` | `40` | Reserved heart height in CSS pixels |
| `priceSelector` | `[data-saved-items-price]` | Machine-readable tile price |
| `priceAmountAttribute` | `data-saved-items-price` | Amount |
| `priceCurrencyAttribute` | `data-saved-items-currency` | Currency code |
| `priceMaxAttribute` | `data-saved-items-price-max` | Range marker; presence means `pr` null |
| `formProductIdSelector` | `[name="product-id"]` | Product-page and quick-view form association. Moved here from the Save item block setting |
| `variantInputSelector` | `[name="id"]` | Quick-view selected variant. The product-page block still has its own theme-editor override |
| `quickViewSelector` | `quick-add-modal` | Quick view container |
| `quickViewProductIdSelector` | `product-info[data-product-id]` | Product ID inside a quick view |
| `quickViewProductIdAttribute` | `data-product-id` | Attribute read on the quick-view container and on nodes matching `quickViewProductIdSelector` |
| `countMarkerSelector` | `[data-saved-items-count]` | Header count |
| `tileNameSelector` | `[data-saved-items-name], .card__heading a, .card__heading` | Accessible name |
| `surfaceRules` | `quickview` on `quick-add-modal`; `recommendations` on `product-recommendations`; `featured-collection` on `slider-component .product-grid`; `search` on `.template-search`; `plp` on `#product-grid, .collection` | Origin surface `w`. A configured name must match `^[a-z][a-z0-9-]{0,63}$` |
| `unavailableItems` | `show` | Saved items page display |
| `savedItemsLimit` | `250` | List limit |

A tile whose product cannot be uniquely identified gets no control. Two
markers that disagree also get no control. Those tiles are counted in
the in-page diagnostics object `SavedItemsDiagnostics` and in
`[data-saved-items-diagnostics]`, as `skipped.unidentified` and
`skipped.conflict`.

A plain tile save is product-only: `v` is null. The shopper chooses a
size later on the saved items page. A quick view is a product form, not
a tile: its control follows the variant selected in that form alone.

`w` is one of the fixed values `pdp`, `plp`, `search`, `quickview`,
`carousel`, `bag`, `saved-page`, `tile`, plus a carousel name held in
`surfaceRules`. Names use `^[a-z][a-z0-9-]{0,63}$`. The client drops a
configured name that fails that syntax when it reads configuration, so a
guest save never records it. The embed records the matching rule with
the highest CSS specificity. Specificity is scored only on the
comma-separated branches that match the tile. Selector lists are split
only at commas that are not inside brackets, quotes, or parentheses,
so a value such as `[data-name="rail,1"]` stays one branch. Supported
selector forms are type, class, ID, attribute, combinators, and those
lists. Specificity counts IDs, then classes, attributes and
pseudo-classes, then types, on each matching branch. Functional
pseudo-classes such as `:where()` are not given full CSS specificity.
If two matching rules have the same specificity, the later rule in
`surfaceRules` wins. If none match, it records `tile`. It never
guesses a named carousel from a heading. An invalid selector disables
only that rule.

The accessible name is resolved in this order: the documented
`data-saved-items-name` marker on a descendant, the tile's own
`data-saved-items-name` attribute, then the tile's product link text,
including when the tile element is itself that link. The same order
is used for tiles and quick views. The search stays inside the tile
or modal. If the name source later disappears, the label falls back
on the next scan. If none of those yields a name, the control keeps
the generic Save / Saved label and the tile is counted in
`SavedItemsDiagnostics.unnamed`.

## Product page form markers

The Save item block reads the shopper's current size from the theme's
product form.

- Variant input selector, default `[name="id"]`. This remains a Save
  item block setting. Dawn writes the chosen variant ID into this
  control, including when the visible options sit outside the form.
- Product ID selector, default `[name="product-id"]`. This now lives in
  app settings as `formProductIdSelector`. Shopify product forms emit
  this hidden field. The control uses it to associate a form with the
  product on the block.

The control looks only inside its own section, quick view, or tile. It
does not search the rest of the page for a form.

If the product is known and the size cannot be read from one uniquely
identified form, the save stores the product with no size and no
variant price. The shopper can choose the size later on the saved
items page. The save is refused only when the block has no product ID.

## Cart block

Add the **Saved items cart** app block to the cart template. Keep the
**Saved items embed** switched on: the cart block reads market key,
sign-in state, and the guest or signed-in list path from that embed.

The cart block adds a **Move to saved items** control to each bag line
it can uniquely associate. Association uses two block settings:

- Cart line selector, default `#main-cart-items .cart-item`. Scope this
  to the intended cart. Dawn's cart page wraps each bag line in
  `.cart-item` inside `#main-cart-items`. The cart drawer uses the same
  class, so a document-wide `.cart-item` selector can match both.
- Cart line key selector, default
  `[data-quantity-line-key], a[href*='/cart/change']`. Dawn 15.5 and
  later write the cart line key on the quantity input. Dawn 15.4 and
  earlier write that key only on the remove link, as the `id` query
  value of `url_to_remove`. The control reads the key from the matched
  marker. If the configured marker is absent from a line, the block
  reads a unique cart-change remove link inside that same line. Each
  source is read on its own, including when one element carries both a
  quantity key and a remove-link `id`. Markers that disagree, or a
  remove link with more than one different `id`, make the line
  unassociable. A line with no unique key still gets no control.

The move control is placed inside the line. On Dawn the line is a
table row, so the control goes in that row's quantity cell.

## Saved items page bag refresh

After a confirmed move to the bag, the saved items page fetches the
theme cart sections named in the **Cart section IDs** setting, default
`cart-drawer,cart-icon-bubble`. Those are Dawn's drawer and header
count. If the theme exposes `cart-drawer.renderContents` or
`cart-notification.renderContents`, the confirmed add and the returned
sections are passed to that renderer, so Dawn can rebind overlay
dismissal and show the added line by key. After a successful drawer
render the host's `is-empty` class is cleared, matching Dawn's product
form. A theme that uses the cart
notification instead can name
`cart-notification-product,cart-notification-button,cart-icon-bubble`.
A refresh response overtaken by a newer add is discarded. The add
itself is not repeated if that refresh fails.

The control looks only inside its own line container. The line's
variant, product, and price come from the cart data Shopify rendered
into the block, matched by that line key. After a cart redraw the
block reads `/cart.js` and places the controls again. If that read
fails, the cart is treated as unknown and the move controls stay
unavailable until a later read succeeds. A line with no key, two
containers sharing a key, or a key that does not match exactly one
cart line gets no control. Immediately before the save and again
before the line is removed, the block reads `/cart.js` and requires
the same unique key, product, and variant.

Price-when-saved is the line's `final_price` as rendered by Liquid.
The raw value is kept only when it round-trips as the same number. A
missing or malformed value is stored as `pr` null. A genuine zero
stays zero.

## Per-surface checklist

Check each of these on the theme, individually:

- The shared product card used on collection, search, and home grids
- Carousels that draw their own tiles, including recommendations and
  featured-collection sliders
- Third-party recommendation services that inject tiles after load

For each surface, confirm the tile has a unique product ID, the heart
sits outside the link, and a late-loaded tile receives a control in
the correct state.

## Troubleshooting

- Hearts not appearing: the embed is off; the tile container selector
  does not match; or the product ID cannot be read uniquely from the
  configured sources. Check `SavedItemsDiagnostics`.
- Controls in the wrong state: the embed state block is missing or the
  guest device list is for another market key. Tile state comes from
  that single page lookup, never from a per-heart request.
- A click opens the product: the control was placed inside the tile
  link, or the placeholder sits inside the link.
- Price-when-saved is null on Dawn tiles: expected, unless the theme
  added the documented price marker.
- Count missing: the theme has no `data-saved-items-count` element.
- After a theme switch: update the markers in app settings.
- Notify me missing: the item is in stock; Klaviyo is not configured
  (`KLAVIYO_API_KEY` and `KLAVIYO_LIST_ID`); the market switch is off;
  or no consent label is set for the shopper's language.

## Back-in-stock on the saved items page

The Notify me control appears on a saved entry whose saved variant is
out of stock. A product-only entry shows it only when every size is out
of stock. Activating it opens a form. A signed-in shopper sees their
account email, not editable. A guest is asked for an email. A
product-only entry asks the shopper to choose an out-of-stock size.

The consent checkbox label comes from app settings, per language, with
an optional per-market override. Set those labels to match the product
page form for each language, so the two routes capture the same consent.
If no label exists for the shopper's language, the form is not offered.
The Notify me button label itself is a saved items page block setting.

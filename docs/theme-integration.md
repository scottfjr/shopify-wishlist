# Theme integration

The Save item block reads the shopper's current size from the theme's
product form. Two selectors are block settings, so a theme can name
the fields it actually renders.

- Variant input selector, default `[name="id"]`. Dawn writes the chosen
  variant ID into this control, including when the visible options sit
  outside the form.
- Product ID selector, default `[name="product-id"]`. Shopify product
  forms emit this hidden field. The control uses it to associate a form
  with the product on the block.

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

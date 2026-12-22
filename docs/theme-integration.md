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
- Cart line key selector, default `[data-quantity-line-key]`. Dawn
  writes the cart line key on the quantity input.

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

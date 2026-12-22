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

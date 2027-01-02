(function (root) {
var S = "bag drawer", placing = 0, gen = 0, observer = null, observed = null, watching = 0, bound = 0;
function api() { return root.SavedItems; }
function ui() { return root.SavedItemsUICore; }
function state() { return ui() && ui().readState && ui().readState(); }
function drawer() { return document.querySelector("cart-drawer"); }
function own(n) { return n && n.nodeType === 1 && n.hasAttribute("data-saved-items-drawer-save"); }
function inOwn(n) { while (n) { if (own(n)) return 1; n = n.parentNode; } return 0; }
function foreign(records) {
for (var i = 0; i < records.length; i++) {
if (inOwn(records[i].target)) continue;
var nodes = [].slice.call(records[i].addedNodes).concat([].slice.call(records[i].removedNodes));
for (var n = 0; n < nodes.length; n++) if (!inOwn(nodes[n])) return 1;
}
return 0;
}
function indexOf(marker) {
var text = marker && marker.getAttribute("data-index");
return text && /^[1-9][0-9]*$/.test(text) ? parseInt(text, 10) : 0;
}
function rowsOf(host) {
if (!host || !host.querySelector) return null;
var scope = host.querySelector("#CartDrawer") || host, rows;
try { rows = scope.querySelectorAll("tr.cart-item"); } catch (e) { return null; }
if (!rows.length) return [];
var seen = {}, list = [];
for (var i = 0; i < rows.length; i += 1) {
var index = indexOf(rows[i].querySelector("[data-index]"));
var hintNode = rows[i].querySelector("[data-quantity-variant-id]");
var hint = api().scalarId(hintNode && hintNode.getAttribute("data-quantity-variant-id"));
if (!index || !hint || seen[index]) return null;
seen[index] = 1;
list.push({ row: rows[i], index: index, hint: hint });
}
for (var n = 1; n <= list.length; n += 1) if (!seen[n]) return null;
return list;
}
function linesOf(cart) {
if (!cart || !Array.isArray(cart.items)) return null;
var lines = [];
for (var i = 0; i < cart.items.length; i += 1) {
var item = cart.items[i] || {}, p = api().scalarId(item.product_id), v = api().scalarId(item.variant_id || item.id);
if (!p || !v) return null;
var cents = item.final_price;
lines.push({ p: p, v: v, price: typeof cents === "number" && cents >= 0 && cents === Math.floor(cents) ? api().parsePrice({ amount: String(cents / 100), currency: cart.currency }) : null });
}
return lines;
}
function clear(host) {
var nodes = (host || document).querySelectorAll("[data-saved-items-drawer-save]");
for (var i = 0; i < nodes.length; i += 1) if (nodes[i].parentNode) nodes[i].parentNode.removeChild(nodes[i]);
}
function paint(block, live, on) {
if (on == null) on = api().hasProduct(ui().currentItems(live, root.localStorage), block.getAttribute("data-product-id"));
var s = live.strings || {}, t = on ? s.saved : s.save, b = block.querySelector("button"), l = block.querySelector("[data-saved-items-label]");
if (b) b.setAttribute("aria-pressed", on ? "true" : "false");
if (l && t) l.textContent = t;
}
function markPending(id, on) {
if (on) ui().markPending(id); else ui().clearPending(id);
var blocks = document.querySelectorAll("[data-saved-items-drawer-save]");
for (var i = 0; i < blocks.length; i += 1) {
if (blocks[i].getAttribute("data-product-id") !== String(id)) continue;
var button = blocks[i].querySelector("button");
if (on) { blocks[i].setAttribute("data-pending", "true"); if (button) button.setAttribute("aria-disabled", "true"); }
else { blocks[i].removeAttribute("data-pending"); if (button) button.removeAttribute("aria-disabled"); }
}
}
function uniqueItems(items) {
var seen = {}, out = [];
for (var i = 0; i < (items || []).length; i += 1) {
var id = String(items[i].p);
if (!seen[id]) { seen[id] = 1; out.push(items[i]); }
}
return out;
}
function place(host, rows, lines, live) {
placing = 1;
var keep = [];
for (var i = 0; i < rows.length; i += 1) {
var line = lines[rows[i].index - 1];
if (!line || rows[i].hint !== line.v) { placing = 0; clear(host); return; }
var mount = rows[i].row.querySelector(".cart-item__quantity") || rows[i].row;
var block = rows[i].row.querySelector("[data-saved-items-drawer-save]");
if (!block) {
block = document.createElement("div");
block.className = "saved-items-drawer-save";
block.setAttribute("data-saved-items-drawer-save", "");
block.innerHTML = '<button type="button" class="saved-items-block__button" data-saved-items-drawer-toggle aria-pressed="false"><span data-saved-items-label></span></button>';
mount.appendChild(block);
}
block.setAttribute("data-product-id", line.p);
block.setAttribute("data-variant-id", line.v);
if (line.price) {
block.setAttribute("data-price-amount", line.price.amount);
block.setAttribute("data-price-currency", line.price.currency);
}
paint(block, live);
if (ui().isPending(line.p)) { block.setAttribute("data-pending", "true"); var pendingButton = block.querySelector("button"); if (pendingButton) pendingButton.setAttribute("aria-disabled", "true"); }
else { block.removeAttribute("data-pending"); var idleButton = block.querySelector("button"); if (idleButton) idleButton.removeAttribute("aria-disabled"); }
keep.push(block);
}
var extras = host.querySelectorAll("[data-saved-items-drawer-save]");
for (var e = 0; e < extras.length; e += 1) if (keep.indexOf(extras[e]) < 0 && extras[e].parentNode) extras[e].parentNode.removeChild(extras[e]);
placing = 0;
}
function refresh() {
var host = drawer(), live = state();
if (!host) return;
if (!live || live.savingAvailable === false || !live.marketKey) { clear(host); return; }
var rows = rowsOf(host);
if (!rows || !rows.length) { clear(host); return; }
var ticket = (gen += 1);
root.fetch(((root.Shopify && root.Shopify.routes && root.Shopify.routes.root) || "/") + "cart.js")
.then(function (res) { if (!res.ok) throw new Error("cart"); return res.json(); })
.then(function (cart) {
if (ticket !== gen) return;
host = drawer() || host;
live = state() || live;
if (!live || live.savingAvailable === false) { clear(host); return; }
rows = rowsOf(host);
var lines = linesOf(cart);
if (!rows || !lines || lines.length !== rows.length) { clear(host); return; }
place(host, rows, lines, live);
})
.catch(function () { if (ticket === gen) clear(drawer() || host); });
}
function tell(live, wasSaved, removed) {
var s = live.strings || {};
ui().announce(removed ? ui().interpolate(s.removedOldest, removed.p) : wasSaved ? s.removedAnnounce : s.savedAnnounce);
}
function bind() {
if (bound) return;
bound = 1;
document.addEventListener("click", function (event) {
var button = event.target && event.target.closest ? event.target.closest("[data-saved-items-drawer-toggle]") : null;
if (!button) return;
event.preventDefault();
event.stopPropagation();
var block = button.closest("[data-saved-items-drawer-save]"), live = state();
if (!block || !live || !live.savingAvailable || !live.marketKey) return;
var productId = block.getAttribute("data-product-id"), variantId = block.getAttribute("data-variant-id");
if (!productId || !variantId || ui().isPending(productId)) return;
var wasSaved = api().hasProduct(ui().currentItems(live, root.localStorage), productId), strings = live.strings || {};
var price = wasSaved ? null : api().parsePrice({ amount: block.getAttribute("data-price-amount"), currency: block.getAttribute("data-price-currency") });
markPending(productId, 1);
paint(block, live, !wasSaved);
if (!api().shouldContactProxy(live.signedIn)) {
try {
var result = wasSaved ? (api().removeGuestItem(live.marketKey, productId, root.localStorage), { removed: null }) : api().addGuestItem(live.marketKey, { p: productId, v: variantId, t: new Date().toISOString(), w: S, pr: price }, live.limit, root.localStorage);
live.count = api().readGuestList(live.marketKey, root.localStorage).length;
ui().writeState(live);
ui().renderAll(live, root.localStorage);
refresh();
if (result.refused) ui().announce(strings.failed); else tell(live, wasSaved, result.removed);
} catch (err) { paint(block, live); ui().announce(strings.failed); }
markPending(productId, 0);
return;
}
ui().postProxy(live, wasSaved ? "/remove" : "/save", { marketKey: live.marketKey, productId: String(productId), variantId: wasSaved ? null : variantId, surface: S, priceWhenSaved: price }).then(function (result) {
var previous = (live.items || []).slice();
var held = previous.filter(function (item) { return !wasSaved || String(item.p) !== String(productId); });
if (!wasSaved && !held.some(function (item) { return String(item.p) === String(productId); })) held.push({ p: String(productId), v: variantId, t: new Date().toISOString(), pr: price, w: S });
live.items = uniqueItems(ui().paintHeld(held, result.items || []));
if (result.removed) live.items = live.items.filter(function (item) { return String(item.p) !== String(result.removed.p); });
live.count = live.items.length;
ui().writeState(live);
var adopted=held[held.length-1],n;for(n=0;n<live.items.length;n++)if(String(live.items[n].p)===String(productId))adopted=live.items[n];
if(wasSaved)ui().noteRemoval(live,productId);else ui().noteAddition(live,adopted,previous,result.removed&&result.removed.p);
ui().renderAll(live, root.localStorage);
refresh();
tell(live, wasSaved, result.removed);
}).catch(function () { paint(block, live); ui().announce(strings.failed); }).then(function () { markPending(productId, 0); });
}, true);
}
function attach() {
var host = drawer();
if (host === observed) return;
if (observer) observer.disconnect();
observer = null;
observed = host;
if (!host) return;
bind();
if (root.MutationObserver) {
observer = new root.MutationObserver(function (records) { if (!placing && foreign(records)) refresh(); });
observer.observe(host, { childList: true, subtree: true });
}
refresh();
}
function start() {
bind();
attach();
if (!watching && root.MutationObserver) {
watching = 1;
new root.MutationObserver(attach).observe(document.documentElement, { childList: true, subtree: true });
}
}
function ready() { if (api() && ui() && state()) start(); else setTimeout(ready, 20); }
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready); else ready();
})(typeof window !== "undefined" ? window : global);

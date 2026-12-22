(function (root) {
  if (typeof document === "undefined") return;

  function loadScript(src, attr) {
    if (document.querySelector("script[" + attr + "]")) return;
    var script = document.createElement("script");
    script.src = src;
    script.setAttribute(attr, "");
    document.head.appendChild(script);
  }

  var current = document.currentScript;
  var src = current && current.src;
  if (!src) {
    var tagged = document.querySelector('script[src*="saved-items-cart.js"]');
    src = tagged && tagged.src;
  }
  if (!src) return;

  function whenReady(test, done) {
    if (test()) {
      done();
      return;
    }
    setTimeout(function () {
      whenReady(test, done);
    }, 20);
  }

  if (!root.SavedItems) {
    loadScript(src.replace(/saved-items-cart\.js/, "saved-items.js"), "data-saved-items-core");
  }
  whenReady(
    function () {
      return Boolean(root.SavedItems);
    },
    function () {
      loadScript(
        src.replace(/saved-items-cart\.js/, "saved-items-cart-associate.js"),
        "data-saved-items-cart-associate",
      );
      whenReady(
        function () {
          return Boolean(root.SavedItemsCartAssociate);
        },
        function () {
          loadScript(
            src.replace(/saved-items-cart\.js/, "saved-items-cart-move.js"),
            "data-saved-items-cart-move",
          );
          whenReady(
            function () {
              return Boolean(root.SavedItemsCartMove);
            },
            function () {
              loadScript(
                src.replace(/saved-items-cart\.js/, "saved-items-cart-ui.js"),
                "data-saved-items-cart-ui",
              );
            },
          );
        },
      );
    },
  );
})(typeof window !== "undefined" ? window : global);

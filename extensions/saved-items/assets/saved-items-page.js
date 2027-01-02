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
    var tagged = document.querySelector('script[src*="saved-items-page.js"]');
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
    loadScript(src.replace(/saved-items-page\.js/, "saved-items.js"), "data-saved-items-core");
  }
  whenReady(
    function () {
      return Boolean(root.SavedItems);
    },
    function () {
      loadScript(
        src.replace(/saved-items-page\.js/, "saved-items-catalog.js"),
        "data-saved-items-catalog",
      );
      whenReady(
        function () {
          return Boolean(root.SavedItemsCatalog);
        },
        function () {
          loadScript(
            src.replace(/saved-items-page\.js/, "saved-items-page-options.js"),
            "data-saved-items-page-options",
          );
          whenReady(
            function () {
              return Boolean(root.SavedItemsPageOptions);
            },
            function () {
              loadScript(
                src.replace(/saved-items-page\.js/, "saved-items-page-render.js"),
                "data-saved-items-page-render",
              );
              whenReady(
                function () {
                  return Boolean(root.SavedItemsPageRender);
                },
                function () {
                  loadScript(
                    src.replace(/saved-items-page\.js/, "saved-items-page-ui.js"),
                    "data-saved-items-page-ui",
                  );
                  whenReady(
                    function () {
                      return Boolean(root.SavedItemsPage);
                    },
                    function () {
                      loadScript(
                        src.replace(/saved-items-page\.js/, "saved-items-stage.js"),
                        "data-saved-items-stage",
                      );
                      whenReady(
                        function () {
                          return Boolean(root.SavedItemsStage);
                        },
                        function () {
                          loadScript(
                            src.replace(/saved-items-page\.js/, "saved-items-page-undo.js"),
                            "data-saved-items-page-undo",
                          );
                          whenReady(
                            function () {
                              return Boolean(root.SavedItemsPageUndo);
                            },
                            function () {
                              loadScript(
                                src.replace(
                                  /saved-items-page\.js/,
                                  "saved-items-page-manage.js",
                                ),
                                "data-saved-items-page-manage",
                              );
                            },
                          );
                        },
                      );
                      loadScript(
                        src.replace(
                          /saved-items-page\.js/,
                          "saved-items-page-bag-refresh.js",
                        ),
                        "data-saved-items-page-bag-refresh",
                      );
                      whenReady(
                        function () {
                          return Boolean(root.SavedItemsPageBagRefresh);
                        },
                        function () {
                          loadScript(
                            src.replace(
                              /saved-items-page\.js/,
                              "saved-items-page-bag.js",
                            ),
                            "data-saved-items-page-bag",
                          );
                        },
                      );
                    },
                  );
                },
              );
            },
          );
        },
      );
    },
  );
})(typeof window !== "undefined" ? window : global);

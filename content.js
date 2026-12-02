(function () {
  "use strict";

  const STYLE_ID = "web-themes-style";
  const match = globalThis.webThemesMatch || {};
  const siteForHost = match.siteForHost;

  let lastKey = "";
  let lastRevision = "";
  let appliedCss = "";
  let paused = false;
  let stopped = false;
  let updateGen = 0;
  let pollTimer = 0;
  let observer = null;

  function runtimeAlive() {
    try {
      return !!(chrome.runtime && chrome.runtime.id);
    } catch (err) {
      return false;
    }
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    paused = true;
    if (pollTimer) clearInterval(pollTimer);
    if (observer) observer.disconnect();
  }

  const SHADOW_STYLE_ID = "web-themes-shadow-style";
  let chatTimer = 0;
  let lastChatWalk = 0;

  function onX() {
    const host = location.hostname;
    return host === "x.com" || host === "twitter.com" || host === "mobile.x.com" || host === "mobile.twitter.com";
  }

  function chatPath() {
    const path = location.pathname;
    return path.indexOf("/i/chat") === 0 || path.indexOf("/messages") === 0;
  }

  function cssForShadow(css) {
    return css.split(":root {").join(":host,:root {");
  }

  function closedShadow(node) {
    try {
      const dom = chrome.dom;
      if (dom && typeof dom.openOrClosedShadowRoot === "function") return dom.openOrClosedShadowRoot(node);
    } catch (err) {
      /* ignore */
    }
    return null;
  }

  function shadowRootOf(node, closed) {
    if (!node || node.nodeType !== 1) return null;
    if (node.shadowRoot) return node.shadowRoot;
    if (!closed) return null;
    return closedShadow(node);
  }

  function collectShadows(root, list, closed) {
    let nodes = [];
    try {
      nodes = root.querySelectorAll("*");
    } catch (err) {
      return;
    }
    for (let i = 0; i < nodes.length; i++) {
      const sr = shadowRootOf(nodes[i], closed);
      if (!sr || list.indexOf(sr) !== -1) continue;
      list.push(sr);
      collectShadows(sr, list, closed);
    }
  }

  function applyShadowStyle(root, cssText) {
    if (!root) return;
    let el = null;
    try {
      el = root.getElementById(SHADOW_STYLE_ID);
    } catch (err) {
      return;
    }
    if (!el) {
      el = document.createElement("style");
      el.id = SHADOW_STYLE_ID;
      try {
        root.appendChild(el);
      } catch (err) {
        return;
      }
    } else if (root.__wtShadow === cssText && el === root.lastElementChild) {
      return;
    }
    el.textContent = cssText;
    root.__wtShadow = cssText;
    try {
      if (el !== root.lastElementChild) root.appendChild(el);
    } catch (err) {
      /* keep the sheet even if it cannot move to the end */
    }
  }

  function isChatRoot(root) {
    try {
      return !!root.querySelector(
        "[data-testid='dm-inbox-panel'],[data-testid='dm-conversation-panel'],[data-testid='dm-message-scroller'],[data-testid='dm-conversation-scroller']"
      );
    } catch (err) {
      return false;
    }
  }

  function chatTargets(list) {
    const targets = [];
    for (let i = 0; i < list.length; i++) {
      const root = list[i];
      if (!isChatRoot(root) || targets.indexOf(root) !== -1) continue;
      targets.push(root);
      let node = root.host;
      while (node) {
        const parent = node.getRootNode ? node.getRootNode() : null;
        if (!parent || parent === document || parent === node) break;
        if (targets.indexOf(parent) === -1) targets.push(parent);
        node = parent.host;
      }
    }
    return targets;
  }

  function pierceChatShadows(css) {
    if (!css || !onX()) return;
    const now = Date.now();
    const settled = document.documentElement.__wtChatOk === css;
    const minGap = settled ? 2000 : chatPath() ? 400 : 1500;
    if (now - lastChatWalk < minGap) return;
    lastChatWalk = now;
    const list = [];
    collectShadows(document, list, false);
    let targets = chatTargets(list);
    if (!targets.length && chatPath()) {
      const deep = [];
      collectShadows(document, deep, true);
      targets = chatTargets(deep);
    }
    if (!targets.length) return;
    const cssText = cssForShadow(css);
    for (let i = 0; i < targets.length; i++) applyShadowStyle(targets[i], cssText);
    document.documentElement.__wtChatOk = css;
  }

  function scheduleChatPierce() {
    if (!onX() || !appliedCss || chatTimer) return;
    if (!chatPath() && document.documentElement.__wtChatOk === appliedCss) return;
    chatTimer = setTimeout(() => {
      chatTimer = 0;
      pierceChatShadows(appliedCss);
    }, 200);
  }

  function injectShadow(root, css) {
    if (!root || root.__wtShadow === css) return;
    let el = null;
    try {
      el = root.getElementById(SHADOW_STYLE_ID);
    } catch (err) {
      return;
    }
    if (!el) {
      el = document.createElement("style");
      el.id = SHADOW_STYLE_ID;
      try {
        root.appendChild(el);
      } catch (err) {
        return;
      }
    }
    el.textContent = css;
    root.__wtShadow = css;
    let nodes = [];
    try {
      nodes = root.querySelectorAll("*");
    } catch (err) {
      return;
    }
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].shadowRoot) injectShadow(nodes[i].shadowRoot, css);
    }
  }

  function onLiveView() {
    return location.hostname === "admin.shopify.com" && location.pathname.indexOf("/analytics/live") !== -1;
  }

  function clearShadowStyles(root) {
    if (!root) return;
    try {
      const el = root.getElementById && root.getElementById(SHADOW_STYLE_ID);
      if (el) el.remove();
      root.__wtShadow = "";
      const nodes = root.querySelectorAll("*");
      const closed = arguments.length > 1 ? arguments[1] : false;
      for (let i = 0; i < nodes.length; i++) {
        const sr = shadowRootOf(nodes[i], closed);
        if (sr) clearShadowStyles(sr, closed);
      }
    } catch (err) {
      /* ignore */
    }
  }

  function pierceShadows(css) {
    if (!css || location.hostname !== "admin.shopify.com") return;
    if (!onLiveView()) {
      clearShadowStyles(document);
      clearPaint(document);
      return;
    }
    const extra = ":host,:host *,*,*::before,*::after{--p-color-text:#fff !important;--p-color-text-secondary:#fff !important;--p-color-text-disabled:#fff !important;--p-color-text-inverse:#fff !important;--p-color-text-inverse-secondary:#fff !important;color:#fff !important;-webkit-text-fill-color:#fff !important;}";
    let nodes = [];
    try {
      nodes = document.querySelectorAll("*");
    } catch (err) {
      return;
    }
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].shadowRoot) injectShadow(nodes[i].shadowRoot, extra);
    }
    schedulePaint();
  }

  let paintQueued = false;

  function schedulePaint() {
    if (paintQueued) return;
    paintQueued = true;
    requestAnimationFrame(() => {
      paintQueued = false;
      if (!onLiveView()) return;
      paintDarkText(document);
    });
  }

  function clearPaint(root) {
    let nodes = [];
    try {
      nodes = root.querySelectorAll ? root.querySelectorAll("*") : [];
    } catch (err) {
      return;
    }
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.shadowRoot) clearPaint(node.shadowRoot);
      if (!node.__wtPaint) continue;
      node.style.removeProperty("color");
      node.style.removeProperty("-webkit-text-fill-color");
      node.__wtPaint = 0;
    }
  }

  function darkFill(value) {
    const match = String(value || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (!match) return false;
    return (+match[1] + +match[2] + +match[3]) / 3 < 170;
  }

  function paintDarkText(root) {
    let nodes = [];
    try {
      nodes = root.querySelectorAll ? root.querySelectorAll("*") : [];
    } catch (err) {
      return;
    }
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.shadowRoot) paintDarkText(node.shadowRoot);
      if (node.__wtPaint) continue;
      node.__wtPaint = 1;
      let color = "";
      let fill = "";
      try {
        const cs = getComputedStyle(node);
        color = cs.color;
        fill = cs.webkitTextFillColor;
      } catch (err) {
        continue;
      }
      if (!darkFill(color) && !darkFill(fill)) continue;
      node.style.setProperty("color", "#fff", "important");
      node.style.setProperty("-webkit-text-fill-color", "#fff", "important");
    }
  }

  function injectCSS(css) {
    let el = document.getElementById(STYLE_ID);
    if (!el) {
      el = document.createElement("style");
      el.id = STYLE_ID;
    }
    el.textContent = css;
    const parent = document.head || document.documentElement;
    parent.appendChild(el);
    lastChatWalk = 0;
    document.documentElement.__wtChatOk = "";
    try {
      pierceShadows(css);
    } catch (err) {
      /* the page sheet is already in place */
    }
    try {
      pierceChatShadows(css);
    } catch (err) {
      /* the page sheet is already in place */
    }
  }

  function clearStyle() {
    appliedCss = "";
    lastKey = "";
    paused = true;
    const el = document.getElementById(STYLE_ID);
    if (el) el.remove();
    document.documentElement.__wtChatOk = "";
    try {
      clearShadowStyles(document, onX());
    } catch (err) {
      /* ignore */
    }
  }

  function removeCSS() {
    updateGen += 1;
    clearStyle();
  }

  function stylePresent() {
    return !!document.getElementById(STYLE_ID);
  }

  function ensureStyle() {
    if (paused || !appliedCss) return;
    if (!stylePresent()) injectCSS(appliedCss);
    else {
      try {
        pierceShadows(appliedCss);
      } catch (err) {
        /* ignore */
      }
      scheduleChatPierce();
    }
  }

  function applyPayload(css, key) {
    if (!css) {
      removeCSS();
      return;
    }
    if (key && key === lastKey && css === appliedCss && stylePresent()) return;
    paused = false;
    appliedCss = css;
    lastKey = key || "";
    injectCSS(css);
  }

  function fetchText(url) {
    if (!url) return Promise.reject(new Error("extension context invalidated"));
    return fetch(url, { cache: "reload" }).then((response) => {
      if (!response.ok) throw new Error(url + " " + response.status);
      return response.text();
    });
  }

  function extUrl(path, token) {
    if (!runtimeAlive()) {
      stop();
      return "";
    }
    try {
      return chrome.runtime.getURL(path) + "?v=" + encodeURIComponent(token);
    } catch (err) {
      stop();
      return "";
    }
  }

  function applyOverlay(catalog, overlay) {
    if (!catalog || !overlay) return catalog;
    if (typeof overlay.enabled === "boolean") catalog.enabled = overlay.enabled;
    const map = overlay.siteEnabled && typeof overlay.siteEnabled === "object" ? overlay.siteEnabled : {};
    const sites = Array.isArray(catalog.sites) ? catalog.sites : [];
    for (let i = 0; i < sites.length; i++) {
      const site = sites[i];
      if (!site || !site.id || !Object.prototype.hasOwnProperty.call(map, site.id)) continue;
      site.enabled = map[site.id] !== false;
    }
    return catalog;
  }

  function applyEnabledFlag(catalog, flagText) {
    if (!catalog || typeof flagText !== "string") return catalog;
    const trimmed = flagText.trim();
    if (trimmed === "false") catalog.enabled = false;
    else if (trimmed === "true") catalog.enabled = true;
    return catalog;
  }

  function loadOverlay() {
    if (!runtimeAlive()) return Promise.resolve({ siteEnabled: {} });
    try {
      if (!chrome.storage || !chrome.storage.local) {
        return Promise.resolve({ siteEnabled: {} });
      }
      return chrome.storage.local.get("enabledOverlay").then((data) => {
        const overlay = data && data.enabledOverlay;
        if (overlay && typeof overlay === "object") return overlay;
        return { siteEnabled: {} };
      }).catch(() => ({ siteEnabled: {} }));
    } catch (err) {
      stop();
      return Promise.resolve({ siteEnabled: {} });
    }
  }

  function checkForUpdate(force) {
    if (stopped || !runtimeAlive()) {
      stop();
      return;
    }
    const hostname = location.hostname;
    const token = String(Date.now());
    const gen = ++updateGen;

    Promise.all([
      fetchText(extUrl("catalog.json", token)),
      fetchText(extUrl("revision", token)).catch(() => token),
      loadOverlay(),
      fetchText(extUrl("enabled", token)).catch(() => ""),
    ])
      .then(([catalogText, revision, overlay, enabledText]) => {
        if (gen !== updateGen) return;
        lastRevision = revision;
        const catalog = applyEnabledFlag(applyOverlay(JSON.parse(catalogText), overlay), enabledText);
        if (catalog && catalog.enabled === false) {
          clearStyle();
          return;
        }
        const site = siteForHost ? siteForHost(catalog, hostname) : null;
        if (!site || !site.css) {
          clearStyle();
          return;
        }
        const key = revision + "\n" + site.id + "\n" + site.css + "\n" + String(site.enabled !== false);
        if (!force && key === lastKey && appliedCss && stylePresent()) return;
        return Promise.all([
          fetchText(extUrl("colors.css", revision || token)).catch(() => ""),
          fetchText(extUrl(site.css, revision || token)),
        ]).then(([colors, siteCss]) => {
          if (gen !== updateGen) return;
          applyPayload([colors, siteCss].filter(Boolean).join("\n"), key);
        });
      })
      .catch((err) => {
        const message = err && err.message ? err.message : String(err || "");
        if (/invalidated|context/i.test(message)) {
          stop();
          return;
        }
        console.warn("web themes:", message);
      });
  }

  function pollRevision() {
    if (stopped || window !== window.top) return;
    if (!runtimeAlive()) {
      stop();
      return;
    }
    if (document.visibilityState !== "visible") return;
    fetchText(extUrl("revision", Date.now()))
      .then((rev) => {
        if (rev === lastRevision) return;
        lastRevision = rev;
        checkForUpdate(true);
      })
      .catch(() => {});
  }

  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (stopped || !msg || msg.type !== "web-themes-reload") return;
      if (typeof msg.css === "string") {
        applyPayload(msg.css, msg.key || String(Date.now()));
        return;
      }
      checkForUpdate(true);
    });
  } catch (err) {
    stop();
  }

  try {
    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (stopped) return;
        if (area === "local" && changes.enabledOverlay) checkForUpdate(true);
      });
    }
  } catch (err) {
    stop();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkForUpdate(true);
  });

  ["astro:after-swap", "astro:page-load", "turbo:load", "turbo:render"].forEach((name) => {
    document.addEventListener(name, ensureStyle);
  });
  window.addEventListener("pageshow", ensureStyle);

  observer = new MutationObserver(() => {
    if (stopped) return;
    ensureStyle();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  if (window === window.top) {
    pollTimer = setInterval(pollRevision, 800);
    setInterval(() => {
      if (stopped || !appliedCss || !onX()) return;
      pierceChatShadows(appliedCss);
    }, 1000);
    let lastPath = location.pathname;
    const onPath = () => {
      if (location.pathname === lastPath) return;
      lastPath = location.pathname;
      if (onX()) {
        lastChatWalk = 0;
        document.documentElement.__wtChatOk = "";
        if (appliedCss) pierceChatShadows(appliedCss);
      }
      if (location.hostname !== "admin.shopify.com") return;
      if (!onLiveView()) clearShadowStyles(document);
      else if (appliedCss) pierceShadows(appliedCss);
    };
    const pushState = history.pushState;
    const replaceState = history.replaceState;
    history.pushState = function () {
      const result = pushState.apply(this, arguments);
      onPath();
      return result;
    };
    history.replaceState = function () {
      const result = replaceState.apply(this, arguments);
      onPath();
      return result;
    };
    window.addEventListener("popstate", onPath);
  }

  checkForUpdate(true);
})();

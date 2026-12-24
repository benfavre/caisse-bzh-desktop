// aot-renderer.js — Pure local PRISM AOT frame renderer for Electron.
// Features:
//  • O(1) structural incremental DOM patcher (reuses DOM nodes, <img>, <svg>,
//    <input>, and mutable action listeners — skips unchanged keep-block-1 subtrees)
//  • Focused-input preservation + debounced coalescing + zero-drop stable data-act
//    relocation when clicking Submit immediately after typing
//  • Inert background behind dialogs, backdrop click-to-close, dialog auto-focus
//  • Desktop POS keyboard shortcuts (Ctrl+F / /, Esc, F2, F4, F8 / Ctrl+Enter)
//  • Hardware USB keyboard barcode scanner wedge
//  • Multi-method Merchant Sign-In (Password, SMS OTP, Phone QR/Device code),
//    Shop switcher, Staff PIN, Concert TPE, and Manage Remote Support cursor + WebRTC

(() => {
  const api = window.prismAot;
  const appEl = document.getElementById("app");
  const splashEl = document.getElementById("splash");
  const modalEl = document.getElementById("host-modal");
  const toastEl = document.getElementById("toast");
  const rsBanner = document.getElementById("rs-banner");
  const rsBannerText = document.getElementById("rs-banner-text");
  const rsBannerToggle = document.getElementById("rs-banner-toggle");
  const rsBannerStop = document.getElementById("rs-banner-stop");
  const rsCanvas = document.getElementById("rs-canvas");

  const SVG_NS = "http://www.w3.org/2000/svg";
  const SVG_TAGS = new Set(["svg", "path", "circle", "rect", "line", "polyline", "polygon", "g", "ellipse"]);
  const HTML_TAGS = new Set([
    "main", "section", "header", "nav", "button", "span", "p", "h1", "h2", "h3", "h4",
    "ul", "li", "label", "select", "option", "div", "input", "textarea", "strong", "em",
  ]);

  let embeddedImages = {};
  let currentModel = null;
  let prevMainTuple = null;
  let prevDialogTuple = null;
  let currentTheme = "light"; // "light" | "dark"
  let toastTimer = null;

  // Input debounce & focus preservation state
  let bufferedInputEl = null;
  let bufferedTimer = null;
  let bufferedValue = null;
  let inFlightInputEl = null;
  let patching = false;

  function showToast(msg) {
    if (!msg) return;
    toastEl.textContent = String(msg);
    toastEl.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 3200);
  }

  function inputIdentity(attrs, index) {
    if (attrs) {
      for (const k of ["id", "data-prism-control", "data-prism-source", "name", "data-act", "placeholder"]) {
        if (attrs[k]) return `${k}:${attrs[k]}`;
      }
    }
    return `index:${index}`;
  }

  function findActionByAttr(node, act) {
    if (!Array.isArray(node) || !act) return -1;
    if (node[1]?.["data-act"] === act && typeof node[3] === "number" && node[3] >= 0) return node[3];
    const kids = node[2];
    if (Array.isArray(kids)) {
      for (let i = 0; i < kids.length; i++) {
        const hit = findActionByAttr(kids[i], act);
        if (hit >= 0) return hit;
      }
    }
    return -1;
  }

  function clearBufferedEdit() {
    clearTimeout(bufferedTimer);
    bufferedTimer = null;
    bufferedInputEl = null;
    bufferedValue = null;
  }

  async function flushBufferedEdit() {
    if (bufferedValue === null || !bufferedInputEl) return false;
    const el = bufferedInputEl;
    const val = bufferedValue;
    const idx = typeof el._prismActionIndex === "number" ? el._prismActionIndex : Number(el.dataset.prismIndex ?? -1);
    clearBufferedEdit();
    if (idx < 0) return false;
    inFlightInputEl = el;
    try {
      await api.action(idx, val);
    } finally {
      if (inFlightInputEl === el) inFlightInputEl = null;
    }
    return true;
  }

  function scheduleInput(el, value) {
    if (bufferedInputEl && bufferedInputEl !== el && bufferedValue !== null) {
      flushBufferedEdit();
    }
    bufferedInputEl = el;
    bufferedValue = value;
    clearTimeout(bufferedTimer);
    const searchLike = el.type === "search" || (el.id || "").includes("search") || (el.id || "").includes("query") ||
      (el.placeholder || "").toLowerCase().includes("recherch");
    const delay = value === "" ? 55 : searchLike ? 140 : 80;
    bufferedTimer = setTimeout(() => { flushBufferedEdit(); }, delay);
  }

  async function handleHostButton(actKey) {
    if (actKey === "host:sync") {
      openMerchantModal();
      return true;
    }
    if (actKey === "host:staff") {
      const st = await api.merchantStatus();
      if (st?.active) openPinModal();
      else openMerchantModal();
      return true;
    }
    if (actKey === "host:shops") {
      const st = await api.merchantStatus();
      if (st?.active && (st.shops || []).length > 1) openShopsModal(st.shops);
      else openMerchantModal();
      return true;
    }
    if (actKey === "host:tpe") {
      openTpeModal();
      return true;
    }
    if (actKey === "host:scan") {
      const searchEl = document.querySelector("#menu-search-input");
      if (searchEl) searchEl.focus();
      showToast("Scannez avec une douchette USB ou saisissez un code-barres");
      return true;
    }
    if (actKey === "host:journal") {
      const salesBtn = document.querySelector('[data-act="tab:floor"]');
      if (salesBtn) salesBtn.click();
      else showToast("Consultez vos tickets dans l’onglet Ventes");
      return true;
    }
    if (actKey === "host:settings") {
      openToolsModal();
      return true;
    }
    if (actKey === "host:labels") {
      api.openPreferences?.("labels");
      return true;
    }
    if (actKey === "host:printer" || actKey === "host:netprint" || actKey === "host:drawer") {
      api.openPreferences?.("printing");
      return true;
    }
    return false;
  }

  let desktopPrefs = {
    kiosk: false,
    kioskTouchEscape: true,
    scanner: { enabled: true, maxIntervalMs: 90, minLength: 4, azertyNormalize: true },
    audio: { enabled: true, volume: 0.35 },
  };
  let audioCtx = null;
  function playTone(kind) {
    if (!desktopPrefs.audio?.enabled) return;
    const vol = Math.max(0, Math.min(1, Number(desktopPrefs.audio?.volume ?? 0.35)));
    if (vol <= 0) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
      const now = audioCtx.currentTime;
      const tone = (freq, start, dur, type = "sine") => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.002, vol * 0.22), start + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(start);
        osc.stop(start + dur + 0.01);
      };
      if (kind === "scan") {
        tone(1180, now, 0.075, "sine");
      } else if (kind === "sale") {
        tone(880, now, 0.09, "triangle");
        tone(1320, now + 0.085, 0.14, "triangle");
      } else if (kind === "error") {
        tone(240, now, 0.16, "sawtooth");
      }
    } catch {}
  }

  const AZERTY_DIGIT_MAP = { "&": "1", "é": "2", "\"": "3", "'": "4", "(": "5", "-": "6", "è": "7", "_": "8", "ç": "9", "à": "0" };
  function normalizeScannedCode(raw) {
    const s = String(raw || "").trim();
    if (!s || !desktopPrefs.scanner?.azertyNormalize) return s;
    if (!/^[0-9&é"'(\-è_çà]+$/.test(s)) return s;
    let out = "";
    for (const ch of s) out += AZERTY_DIGIT_MAP[ch] ?? ch;
    return out;
  }

  function applyDesktopPrefs(next) {
    if (!next || typeof next !== "object") return;
    desktopPrefs = {
      ...desktopPrefs,
      ...next,
      scanner: { ...desktopPrefs.scanner, ...(next.scanner || {}) },
      audio: { ...desktopPrefs.audio, ...(next.audio || {}) },
    };
    const bar = document.getElementById("kiosk-bar");
    if (bar) bar.classList.toggle("hidden", !(desktopPrefs.kiosk && desktopPrefs.kioskTouchEscape));
  }

  async function openToolsModal() {
    const st = await api.merchantStatus();
    const isDark = currentTheme === "dark";
    showModal(`
      <h2>Outils et réglages</h2>
      <p class="sub">${st?.active ? `Boutique active : <strong>${escapeHtml(st.shopName || st.shopId)}</strong>` : "Mode formation local : connectez votre boutique pour synchroniser."}</p>
      <div class="host-actions" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:14px;">
        <button type="button" class="host-btn host-btn-pri" id="tl-merchant">${st?.active ? "Compte boutique" : "Connexion boutique"}</button>
        <button type="button" class="host-btn host-btn-sec" id="tl-prefs">Réglages du poste</button>
        <button type="button" class="host-btn host-btn-sec" id="tl-reprint">Réimprimer dernier ticket</button>
        <button type="button" class="host-btn host-btn-sec" id="tl-drawer">Ouvrir le tiroir-caisse</button>
        <button type="button" class="host-btn host-btn-sec" id="tl-theme">${isDark ? "Passer en thème clair" : "Passer en thème sombre"}</button>
        <button type="button" class="host-btn host-btn-sec" id="tl-tpe">Terminal carte (TPE)</button>
        <button type="button" class="host-btn host-btn-sec" id="tl-rs">Téléassistance</button>
        <button type="button" class="host-btn host-btn-sec" id="tl-close">Fermer</button>
      </div>
    `, {
      onMount(card) {
        card.querySelector("#tl-close").onclick = closeModal;
        card.querySelector("#tl-merchant").onclick = () => openMerchantModal();
        card.querySelector("#tl-prefs").onclick = () => { closeModal(); api.openPreferences?.("general"); };
        card.querySelector("#tl-reprint").onclick = async () => { closeModal(); await api.reprintLast?.(); };
        card.querySelector("#tl-drawer").onclick = async () => { closeModal(); await api.kickDrawer?.(); };
        card.querySelector("#tl-tpe").onclick = () => openTpeModal();
        card.querySelector("#tl-rs").onclick = () => openRemoteSupportModal();
        card.querySelector("#tl-theme").onclick = async () => {
          const next = currentTheme === "dark" ? "light" : "dark";
          if (api.setTheme) {
            await api.setTheme(next);
          } else {
            currentTheme = next;
            document.body.classList.toggle("dark", next === "dark");
            api.resize({ width: window.innerWidth, dark: next === "dark" });
          }
          closeModal();
          showToast(next === "dark" ? "Thème sombre activé" : "Thème clair activé");
        };
      },
    });
  }

  async function triggerBoundClick(el) {
    if (!el || el.disabled || el.closest("[inert]")) return;
    const actKey = el.getAttribute("data-act") || "";
    if (actKey.startsWith("host:") && await handleHostButton(actKey)) return;
    let idx = typeof el._prismActionIndex === "number" ? el._prismActionIndex : -1;
    const flushed = await flushBufferedEdit();
    if (flushed) {
      // Re-resolve shifted action index after pending edit committed
      if (typeof el._prismActionIndex === "number" && el.isConnected) {
        idx = el._prismActionIndex;
      } else if (actKey && currentModel?.tree) {
        const relocated = findActionByAttr(currentModel.tree, actKey);
        if (relocated >= 0) idx = relocated;
      }
    }
    if (idx >= 0) api.action(idx, null);
  }

  function argbToCssColor(val) {
    return String(val).replace(/#([0-9a-fA-F]{2})([0-9a-fA-F]{6})\b/g, (_m, a, rgb) => `#${rgb}${a}`);
  }

  const NON_TOUCH_INPUT_TYPES = { checkbox: 1, radio: 1, hidden: 1, range: 1, color: 1 };
  const CENTERABLE_LEAF_TAGS = {
    span: 1, div: 1, p: 1, a: 1, b: 1, strong: 1, em: 1, small: 1,
    label: 1, li: 1, h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1, header: 1, footer: 1
  };
  const styleCssCache = new WeakMap();
  function compileInlineCss(styleObj, tag, attrs) {
    if (globalThis.__prismDomStyle && typeof globalThis.__prismDomStyle.compilePrismInlineCss === "function") {
      return globalThis.__prismDomStyle.compilePrismInlineCss(styleObj, tag, attrs);
    }
    const normTag = typeof tag === "string" ? tag.toLowerCase() : "";
    const inputType = normTag === "input" && attrs && typeof attrs.type === "string" ? attrs.type.toLowerCase() : "";
    const isTouchControl = normTag === "button" || normTag === "select" || (normTag === "input" && !NON_TOUCH_INPUT_TYPES[inputType]);

    if (!styleObj || typeof styleObj !== "object") {
      if (normTag === "button") return "display:inline-flex;align-items:center;justify-content:center;min-height:44px;";
      if (isTouchControl) return "min-height:44px;";
      return "";
    }

    const cacheKey = normTag + ":" + inputType;
    let byTag = styleCssCache.get(styleObj);
    if (byTag) {
      const cached = byTag.get(cacheKey);
      if (cached !== undefined) return cached;
    }

    let css = "";
    let hasBorder = false, hasBorderTop = false, hasBorderBottom = false, hasBorderLeft = false, hasBorderRight = false;
    let elevation = 0, shadowColor = "";
    const display = typeof styleObj.display === "string" ? styleObj.display.trim() : "";
    const isGrid = display === "grid";
    const isHidden = display === "none";
    let hasWeights = false, hasGapOrFlexProps = false, hasFlexDirection = false;
    let hasHeight = false, hasMinHeight = false, hasAlignItems = false, hasJustifyContent = false;
    let hasFlex = false, hasMinWidth = false, hasMarginBottom = false, isBorderless = false, textAlignCenter = false;

    for (const [k, rawV] of Object.entries(styleObj)) {
      if (typeof rawV !== "string" || !rawV.length) continue;
      if (k === "columns" || k === "weights" || k === "gradient" || k === "elevation" || k === "shadow" || k === "active-opacity" || k === "max-lines" || k === "ellipsize") {
        if (k === "weights" && isGrid) {
          const tracks = rawV.trim().split(/\s+/).map((n) => `minmax(0, ${n}fr)`).join(" ");
          css += `grid-template-columns:${tracks};`;
          hasWeights = true;
        } else if (k === "gradient" && rawV !== "none") {
          const fixed = argbToCssColor(rawV);
          css += fixed.includes("gradient(") ? `background-image:${fixed};` : `background-image:linear-gradient(${fixed});`;
        } else if (k === "elevation") {
          elevation = Math.max(0, Number(rawV) || 0);
        } else if (k === "shadow") {
          shadowColor = argbToCssColor(rawV);
        }
        continue;
      }
      const v = argbToCssColor(rawV);
      if (k === "border-width") {
        if (v === "0" || v === "0px") isBorderless = true;
        else hasBorder = true;
      } else if (k === "border-top-width" && v !== "0" && v !== "0px") hasBorderTop = true;
      else if (k === "border-bottom-width" && v !== "0" && v !== "0px") hasBorderBottom = true;
      else if (k === "border-left-width" && v !== "0" && v !== "0px") hasBorderLeft = true;
      else if (k === "border-right-width" && v !== "0" && v !== "0px") hasBorderRight = true;
      else if (k === "row-gap" || k === "column-gap") hasGapOrFlexProps = true;
      else if (k === "flex-direction") { hasGapOrFlexProps = true; hasFlexDirection = true; }
      else if (k === "align-items") { hasGapOrFlexProps = true; hasAlignItems = true; }
      else if (k === "justify-content") { hasGapOrFlexProps = true; hasJustifyContent = true; }
      else if (k === "height" && v !== "auto") hasHeight = true;
      else if (k === "min-height" && v !== "auto") hasMinHeight = true;
      else if (k === "flex") hasFlex = true;
      else if (k === "min-width") hasMinWidth = true;
      else if (k === "margin-bottom") hasMarginBottom = true;
      else if (k === "text-align" && v === "center") textAlignCenter = true;
      css += `${k}:${v};`;
    }
    if (isGrid && !hasWeights && styleObj.columns) {
      const cols = Math.max(1, parseInt(styleObj.columns, 10) || 1);
      css += `grid-template-columns:repeat(${cols}, minmax(0, 1fr));`;
    }
    if (hasBorder) css += "border-style:solid;";
    if (hasBorderTop) css += "border-top-style:solid;";
    if (hasBorderBottom) css += "border-bottom-style:solid;";
    if (hasBorderLeft) css += "border-left-style:solid;";
    if (hasBorderRight) css += "border-right-style:solid;";
    if (elevation > 0) {
      const sc = shadowColor || "rgba(16, 40, 34, 0.10)";
      css += `box-shadow:0 ${Math.round(elevation)}px ${Math.round(elevation * 3.5)}px ${sc};`;
    }
    if (!isHidden) {
      if (!display && hasHeight && textAlignCenter && CENTERABLE_LEAF_TAGS[normTag]) {
        css += "display:inline-flex;";
        if (!hasAlignItems) css += "align-items:center;";
        if (!hasJustifyContent) css += "justify-content:center;";
      } else if (!display && normTag === "button") {
        css += "display:inline-flex;";
        if (!hasAlignItems) css += "align-items:center;";
        if (!hasJustifyContent) css += "justify-content:center;";
      } else if (!display && hasGapOrFlexProps) {
        css += "display:flex;";
        if (!hasFlexDirection) css += "flex-direction:column;";
      } else if (!display && normTag === "label" && hasMarginBottom) {
        css += "display:block;";
      }
      if (isTouchControl && !hasHeight && !hasMinHeight) css += "min-height:44px;";
      if (hasFlex && !hasMinWidth) css += "min-width:0;";
      if ((normTag === "input" || normTag === "textarea") && isBorderless) css += "outline:none;border-radius:inherit;";
    }
    if (!byTag) { byTag = new Map(); styleCssCache.set(styleObj, byTag); }
    byTag.set(cacheKey, css);
    return css;
  }

  // The worker can emit the light register palette even in dark mode. Keep
  // its original ARGB values as fallbacks so cached styles follow theme changes
  // instantly, without filtering product photos or rewriting vendor assets.
  const surfaces = {
    "#fffbf7ee": "canvas", "#fffaf7ef": "canvas", "#fffffcf7": "canvas",
    "#ffffffff": "panel", "#ffe7edf4": "well", "#ffefe9dc": "well",
    "#fffff9e6": "well", "#ffecf0ee": "well", "#ffe4ddcc": "line",
    "#ff102a43": "primary", "#ff0e1b28": "primary", "#ff1f4468": "primary",
  };
  const inks = {
    "#ff0e1b28": "ink", "#ff0c2032": "ink", "#ff102a43": "ink",
    "#ff1f4468": "ink", "#ff33475e": "ink", "#ff5e6b7a": "muted",
    "#ff5e6b79": "muted", "#ff5e6f80": "muted", "#ff617185": "muted", "#ff597169": "muted",
  };
  const themedStyles = new WeakMap();
  function themedStyle(style) {
    if (!style || typeof style !== "object") return style;
    if (themedStyles.has(style)) return themedStyles.get(style);
    const background = style["background-color"];
    const result = { ...style };
    for (const [key, value] of Object.entries(style)) {
      let role;
      if (key === "background-color") role = surfaces[value];
      if (key === "color" && background !== "#ffffc629") role = inks[value];
      if (key.startsWith("border") && key.endsWith("color") &&
          ["#ffe4ddcc", "#ffe8dcc5", "#ffdde5e0"].includes(value)) role = "line";
      if (role) result[key] = "var(--pos-" + role + ", " + value + ")";
    }
    themedStyles.set(style, result);
    return result;
  }

  function applyStyle(el, styleObj, tag, attrs) {
    styleObj = themedStyle(styleObj);
    const resolvedTag = tag || (el.tagName ? el.tagName.toLowerCase() : "");
    if (globalThis.__prismDomStyle && typeof globalThis.__prismDomStyle.applyPrismStyle === "function") {
      globalThis.__prismDomStyle.applyPrismStyle(el, styleObj, resolvedTag, attrs);
      return;
    }
    const css = compileInlineCss(styleObj, resolvedTag, attrs);
    if (el._prismCss !== css) {
      el._prismCss = css;
      if (css) el.setAttribute("style", css);
      else el.removeAttribute("style");
    }
  }

  function imageUrlFor(key) {
    if (!key) return "";
    if (embeddedImages[key]) return `data:image/jpeg;base64,${embeddedImages[key]}`;
    if (key.startsWith("https://caisse.bzh/")) return key;
    return "";
  }

  function bindClick(el, index) {
    el._prismActionIndex = index;
    if (!el._prismBoundClick) {
      el._prismBoundClick = true;
      el.addEventListener("click", (ev) => {
        if (el._prismActionIndex < 0) return;
        ev.stopPropagation();
        triggerBoundClick(el);
      });
    }
  }

  function syncAttrs(el, prevAttrs, nextAttrs, isSvg, tag) {
    if (prevAttrs === nextAttrs) return;
    if (prevAttrs) {
      for (const k of Object.keys(prevAttrs)) {
        if (k === "value" || k.startsWith("on")) continue;
        if (!(k in nextAttrs) || nextAttrs[k] === undefined || nextAttrs[k] === null) {
          if (k === "disabled" && "disabled" in el) el.disabled = false;
          else if (k === "class" && !isSvg) el.className = "";
          else el.removeAttribute(k);
        }
      }
    }
    for (const [k, v] of Object.entries(nextAttrs)) {
      if (v === undefined || v === null || k.startsWith("on")) continue;
      if (prevAttrs && prevAttrs[k] === v) continue;
      if (k === "disabled") {
        if ("disabled" in el) el.disabled = true;
        else el.setAttribute("disabled", "");
      } else if (k === "class" && !isSvg) {
        el.className = String(v);
      } else if (k === "value" && tag === "option") {
        el.value = String(v);
      } else if (k !== "value") {
        el.setAttribute(k, String(v));
      }
    }
  }

  function syncImageChild(el, key, alt) {
    const src = imageUrlFor(key);
    let img = el._prismImgEl || null;
    if (!src) {
      if (img && img.parentNode === el) el.removeChild(img);
      el._prismImgEl = null;
      return;
    }
    if (!img) {
      img = document.createElement("img");
      img.className = "prism-img";
      img.loading = "lazy";
      el._prismImgEl = img;
    }
    if (img.src !== src) img.src = src;
    if (img.alt !== alt) img.alt = alt;
    if (img.parentNode !== el) el.insertBefore(img, el.firstChild);
  }

  function buildElement(tuple, inSvg = false) {
    if (typeof tuple === "string") return document.createTextNode(tuple);
    if (!Array.isArray(tuple)) return document.createTextNode("");

    const tag = String(tuple[0] || "div");
    const attrs = tuple[1] && typeof tuple[1] === "object" ? tuple[1] : {};
    const kids = Array.isArray(tuple[2]) ? tuple[2] : [];
    const index = typeof tuple[3] === "number" ? tuple[3] : -1;
    const style = tuple[4];
    const mode = tuple[5];
    const isSvg = inSvg || tag === "svg";

    if (!isSvg && (tag === "input" || tag === "textarea")) {
      const el = document.createElement(tag);
      const key = inputIdentity(attrs, index);
      el.dataset.prismInputKey = key;
      el._prismTag = tag;
      el._prismActionIndex = index;
      el.dataset.prismIndex = String(index);
      el.addEventListener("input", () => {
        if (patching) return;
        const raw = el.type === "number" ? el.value.replace(",", ".") : el.value;
        scheduleInput(el, raw);
      });
      el.addEventListener("blur", () => {
        if (bufferedInputEl === el && bufferedValue !== null) flushBufferedEdit();
      });
      el.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && tag === "input") {
          if (el.id === "menu-search-input") {
            const code = el.value.trim();
            if (code) {
              ev.preventDefault();
              clearBufferedEdit();
              api.barcode(code);
            }
          } else if (bufferedInputEl === el && bufferedValue !== null) {
            flushBufferedEdit();
          }
        }
      });
      syncAttrs(el, null, attrs, false, tag);
      if (tag === "input") el.type = attrs.type || "text";
      el.disabled = index < 0 || "disabled" in attrs;
      applyStyle(el, style, tag, attrs);
      el.value = String(attrs.value ?? "");
      return el;
    }

    if (mode === "compact-text-1") {
      const wrap = document.createElement("div");
      wrap._prismTag = "compact-text-1";
      wrap.className = (attrs.class ? attrs.class + " " : "") + "compact-rows";
      applyStyle(wrap, style, "div", attrs);
      patchCompactRows(wrap, null, kids);
      return wrap;
    }

    const domTag = isSvg && SVG_TAGS.has(tag) ? tag : (HTML_TAGS.has(tag) ? tag : "div");
    const el = isSvg && SVG_TAGS.has(tag) ? document.createElementNS(SVG_NS, domTag) : document.createElement(domTag);
    el._prismTag = tag;
    el._prismIsSvg = isSvg;

    syncAttrs(el, null, attrs, isSvg, tag);
    if (!isSvg) applyStyle(el, style, tag, attrs);

    if (attrs["data-image"]) {
      syncImageChild(el, String(attrs["data-image"]), attrs["aria-label"] || "");
    }

    if (tag === "select") {
      el.disabled = index < 0 || "disabled" in attrs;
      el._prismActionIndex = index;
      el.addEventListener("change", async () => {
        await flushBufferedEdit();
        if (el._prismActionIndex >= 0) api.action(el._prismActionIndex, el.value);
      });
      syncSelectOptions(el, kids, String(attrs.value ?? ""));
      return el;
    }

    if (tag === "button") {
      el.type = "button";
      el.disabled = index < 0 || "disabled" in attrs;
      bindClick(el, index);
    } else if (index >= 0) {
      el.style.cursor = "pointer";
      bindClick(el, index);
    }

    for (let i = 0; i < kids.length; i++) {
      el.appendChild(buildElement(kids[i], isSvg));
    }
    return el;
  }

  function syncSelectOptions(el, kids, value) {
    el.replaceChildren();
    for (const opt of kids) {
      if (!Array.isArray(opt)) continue;
      const o = document.createElement("option");
      o.value = String(opt[1]?.value ?? "");
      o.textContent = (opt[2] || []).map((c) => (typeof c === "string" ? c : "")).join("");
      el.appendChild(o);
    }
    el.value = value;
  }

  function patchCompactRows(wrap, prevKids, nextKids) {
    if (prevKids === nextKids) return;
    const len = nextKids.length;
    while (wrap.childNodes.length > len) wrap.removeChild(wrap.lastChild);
    for (let i = 0; i < len; i++) {
      const row = nextKids[i];
      if (!Array.isArray(row)) continue;
      let btn = wrap.childNodes[i];
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "compact-row";
        wrap.appendChild(btn);
      }
      const label = String(row[1] ?? "");
      if (btn.textContent !== label) btn.textContent = label;
      const aria = String(row[2] || "");
      if (aria) btn.setAttribute("aria-label", aria);
      else btn.removeAttribute("aria-label");
      const rIdx = typeof row[3] === "number" ? row[3] : -1;
      btn.disabled = rIdx < 0;
      bindClick(btn, rIdx);
    }
  }

  // Structural in-place DOM patcher: O(1) skip on identical tuple refs (keep-block-1!),
  // preserves focused <input>, <img>, <svg>, and scroll offsets cleanly.
  function patchDom(dom, prev, next, inSvg = false) {
    if (prev === next && dom) return dom;

    // Text node fast path
    if (typeof next === "string") {
      if (dom && dom.nodeType === Node.TEXT_NODE) {
        if (dom.nodeValue !== next) dom.nodeValue = next;
        return dom;
      }
      return document.createTextNode(next);
    }
    if (!Array.isArray(next)) return document.createTextNode("");

    const tag = String(next[0] || "div");
    const attrs = next[1] && typeof next[1] === "object" ? next[1] : {};
    const kids = Array.isArray(next[2]) ? next[2] : [];
    const index = typeof next[3] === "number" ? next[3] : -1;
    const style = next[4];
    const mode = next[5];
    const isSvg = inSvg || tag === "svg";
    const expectedTag = mode === "compact-text-1" ? "compact-text-1" : tag;

    const canReuse =
      dom &&
      dom.nodeType === Node.ELEMENT_NODE &&
      dom._prismTag === expectedTag &&
      Boolean(dom._prismIsSvg) === Boolean(mode === "compact-text-1" ? false : isSvg) &&
      (tag !== "input" && tag !== "textarea" || dom.dataset.prismInputKey === inputIdentity(attrs, index));

    if (!canReuse) {
      return buildElement(next, inSvg);
    }

    const prevAttrs = Array.isArray(prev) && prev[1] && typeof prev[1] === "object" ? prev[1] : null;
    const prevKids = Array.isArray(prev) && Array.isArray(prev[2]) ? prev[2] : null;

    if (expectedTag === "compact-text-1") {
      dom.className = (attrs.class ? attrs.class + " " : "") + "compact-rows";
      applyStyle(dom, style, "div", attrs);
      patchCompactRows(dom, prevKids, kids);
      return dom;
    }

    if (!isSvg && (tag === "input" || tag === "textarea")) {
      dom._prismActionIndex = index;
      dom.dataset.prismIndex = String(index);
      syncAttrs(dom, prevAttrs, attrs, false, tag);
      if (tag === "input" && dom.type !== (attrs.type || "text")) dom.type = attrs.type || "text";
      dom.disabled = index < 0 || "disabled" in attrs;
      applyStyle(dom, style, tag, attrs);
      const desired = String(attrs.value ?? "");
      const keepUserText =
        document.activeElement === dom &&
        ((bufferedInputEl === dom && bufferedValue !== null) || inFlightInputEl === dom);
      if (!keepUserText && dom.value !== desired) {
        dom.value = desired;
      }
      return dom;
    }

    syncAttrs(dom, prevAttrs, attrs, isSvg, tag);
    if (!isSvg) applyStyle(dom, style, tag, attrs);

    if (tag === "select") {
      dom._prismActionIndex = index;
      dom.disabled = index < 0 || "disabled" in attrs;
      syncSelectOptions(dom, kids, String(attrs.value ?? ""));
      return dom;
    }

    if (tag === "button") {
      dom.disabled = index < 0 || "disabled" in attrs;
      bindClick(dom, index);
    } else if (index >= 0) {
      dom.style.cursor = "pointer";
      bindClick(dom, index);
    } else if (dom._prismBoundClick) {
      dom._prismActionIndex = -1;
      dom.style.cursor = "";
    }

    if (attrs["data-image"] || prevAttrs?.["data-image"]) {
      syncImageChild(dom, attrs["data-image"] ? String(attrs["data-image"]) : "", attrs["aria-label"] || "");
    }

    // Offset by 1 if a managed <img> child sits at childNodes[0]
    const offset = dom._prismImgEl && dom._prismImgEl.parentNode === dom ? 1 : 0;

    // Fast skip if the kids array reference itself is identical (keep-block-1!)
    if (prevKids === kids) return dom;

    // Preserve focused input even if sibling indices shifted (e.g., × clear button appearing)
    const active = document.activeElement;
    const focusedInside =
      active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA") && active.parentNode === dom
        ? active : null;
    const focusedKey = focusedInside ? focusedInside.dataset.prismInputKey : null;

    if (focusedInside && focusedKey) {
      // Find target index for focused input in next kids
      let targetIdx = -1;
      for (let i = 0; i < kids.length; i++) {
        const k = kids[i];
        if (Array.isArray(k) && (k[0] === "input" || k[0] === "textarea") && inputIdentity(k[1], k[3]) === focusedKey) {
          targetIdx = i;
          break;
        }
      }
      if (targetIdx >= 0) {
        // Patch focused input in place and reconcile siblings before & after it without detaching it
        patchDom(focusedInside, null, kids[targetIdx], isSvg);
        // Remove siblings before focusedInside and re-insert patched ones
        while (focusedInside.previousSibling && focusedInside.previousSibling !== dom._prismImgEl) {
          dom.removeChild(focusedInside.previousSibling);
        }
        for (let i = 0; i < targetIdx; i++) {
          dom.insertBefore(buildElement(kids[i], isSvg), focusedInside);
        }
        while (focusedInside.nextSibling) {
          dom.removeChild(focusedInside.nextSibling);
        }
        for (let i = targetIdx + 1; i < kids.length; i++) {
          dom.appendChild(buildElement(kids[i], isSvg));
        }
        return dom;
      }
    }

    for (let i = 0; i < kids.length; i++) {
      const existing = dom.childNodes[i + offset] || null;
      const oldChild = prevKids && i < prevKids.length ? prevKids[i] : null;
      const patched = patchDom(existing, oldChild, kids[i], isSvg);
      if (!existing) {
        dom.appendChild(patched);
      } else if (patched !== existing) {
        dom.replaceChild(patched, existing);
      }
    }
    while (dom.childNodes.length > kids.length + offset) {
      dom.removeChild(dom.lastChild);
    }
    return dom;
  }

  function setBackgroundInert(inert) {
    for (const child of appEl.children) {
      if (!child.classList.contains("prism-dialog-backdrop")) {
        child.inert = inert;
      }
    }
  }

  let prismOpener = null;
  function closeActivePrismDialog() {
    const backdrop = appEl.querySelector(":scope > .prism-dialog-backdrop");
    if (!backdrop) return false;
    const closeBtn = backdrop.querySelector('[data-act="sheet:close"], [data-act="drawer:close"]');
    if (closeBtn) {
      closeBtn.click();
      return true;
    }
    api.back();
    return true;
  }

  // Keep the actual tender amounts and the worker's confirmation action.
  // "Encaissé" is misleading while the ticket is still waiting for validation.
  function showPendingPayment(main) {
    const pad = main.querySelector('[data-act="settle"]:enabled')?.closest(".paypad");
    if (!pad) return;
    const label = pad.querySelector(".pay-due .k");
    if (label?.textContent.trim().toLowerCase() === "encaissé") {
      label.textContent = "Règlement saisi · à valider";
      const summary = pad.querySelector(".pay-due .rem");
      if (summary && !summary.childElementCount) {
        summary.textContent = summary.textContent.replace("· payé ", "· saisi ");
      }
    }
  }

  function mountFrame(model) {
    if (!model || !Array.isArray(model.tree)) return;
    // Never patch a merchant view onto the demo DOM. This also retires stale
    // click targets, search timers, scroll offsets and a previous dialog.
    if (currentModel && (Boolean(currentModel.checkpoint) !== Boolean(model.checkpoint) ||
        currentModel.identity?.name !== model.identity?.name)) {
      clearBufferedEdit();
      prevMainTuple = prevDialogTuple = prismOpener = null;
      appEl.replaceChildren();
    }
    currentModel = model;
    splashEl.classList.add("hidden");

    patching = true;
    try {
      const tree = model.tree;
      const isDialog = !!(tree[1] && "data-dialog" in tree[1]);
      if (publicationButton) publicationButton.disabled = isDialog;
      if (todayButton) todayButton.disabled = isDialog;
      if (isDialog) {
        let backdrop = appEl.querySelector(":scope > .prism-dialog-backdrop");
        const newlyOpened = !backdrop;
        if (!backdrop) {
          prismOpener = document.activeElement;
          backdrop = document.createElement("div");
          backdrop.className = "prism-dialog-backdrop";
          backdrop.addEventListener("click", (ev) => {
            if (ev.target === backdrop) closeActivePrismDialog();
          });
          appEl.appendChild(backdrop);
        }
        setBackgroundInert(true);
        const existingSurface = backdrop.firstElementChild;
        const surface = patchDom(existingSurface, prevDialogTuple, tree, false);
        surface.classList.add("prism-dialog-surface");
        surface.setAttribute("role", "dialog");
        surface.setAttribute("aria-modal", "true");
        const title = surface.querySelector(".sheet-h .t, h2");
        if (title) {
          if (!title.id) title.id = "prism-dialog-title";
          surface.setAttribute("aria-labelledby", title.id);
        } else surface.removeAttribute("aria-labelledby");
        if (!existingSurface) backdrop.appendChild(surface);
        else if (surface !== existingSurface) backdrop.replaceChild(surface, existingSurface);
        prevDialogTuple = tree;

        if (newlyOpened || surface !== existingSurface) {
          const firstInput = surface.querySelector("input:not([disabled]), textarea:not([disabled])");
          surface.tabIndex = -1;
          (firstInput || surface).focus({ preventScroll: true });
        }
      } else {
        const backdrop = appEl.querySelector(":scope > .prism-dialog-backdrop");
        if (backdrop) {
          backdrop.remove();
          prevDialogTuple = null;
        }
        setBackgroundInert(false);
        const existingMain = appEl.firstElementChild;
        const patchedMain = patchDom(existingMain, prevMainTuple, tree, false);
        if (!existingMain) appEl.appendChild(patchedMain);
        else if (patchedMain !== existingMain) appEl.replaceChild(patchedMain, existingMain);
        showPendingPayment(patchedMain);
        if (publicationButton) publicationButton.disabled = !!patchedMain.querySelector(".paypad");
        if (todayButton) todayButton.disabled = !!patchedMain.querySelector(".paypad");
        if (backdrop) {
          prismOpener?.focus({ preventScroll: true });
          prismOpener = null;
        }
        prevMainTuple = tree;
      }
    } finally {
      patching = false;
    }
    updatePrivacyMask();
  }

  // Automatic privacy mask when a password field or login modal is focused
  function updatePrivacyMask() {
    const active = document.activeElement;
    const sensitive = !!(active && active.tagName === "INPUT" && active.type === "password") ||
      (!modalEl.classList.contains("hidden") && modalEl.dataset.sensitive === "1");
    for (const track of rtcStream?.getVideoTracks() || []) track.enabled = !sensitive;
    api.remoteSupportSetMasked(sensitive);
  }
  document.addEventListener("focusin", updatePrivacyMask);
  document.addEventListener("focusout", updatePrivacyMask);

  // Desktop POS keyboard shortcuts + USB hardware barcode scanner wedge
  let scanBuf = "";
  let scanLastAt = 0;
  document.addEventListener("keydown", (ev) => {
    // Ctrl+F focuses active search field anywhere
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "f" && modalEl.classList.contains("hidden")) {
      const search = appEl.querySelector(":scope > .prism-dialog-backdrop input[type='search'], #menu-search-input, #help-query, #mod-search-input");
      if (search && !search.closest("[inert]")) {
        ev.preventDefault();
        search.focus();
        search.select?.();
        return;
      }
    }

    if (ev.key === "Escape") {
      if (!modalEl.classList.contains("hidden")) {
        ev.preventDefault();
        closeModal();
        return;
      }
      if (closeActivePrismDialog()) {
        ev.preventDefault();
        return;
      }
      const guideBack = appEl.querySelector('[data-act="guide:back"]');
      if (guideBack && !guideBack.closest("[inert]")) {
        ev.preventDefault();
        guideBack.click();
        return;
      }
      api.back();
      return;
    }

    const tag = document.activeElement?.tagName;
    const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    if (!modalEl.classList.contains("hidden")) return;

    if (!inInput) {
      if (ev.key === "/") {
        const search = appEl.querySelector("#menu-search-input, #help-query, #mod-search-input");
        if (search && !search.closest("[inert]")) {
          ev.preventDefault();
          search.focus();
          return;
        }
      } else if (ev.key === "F2") {
        const b = appEl.querySelector('[data-act="custom"]');
        if (b && !b.closest("[inert]")) { ev.preventDefault(); b.click(); return; }
      } else if (ev.key === "F4") {
        const b = appEl.querySelector('[data-act="discount"]');
        if (b && !b.closest("[inert]")) { ev.preventDefault(); b.click(); return; }
      } else if (ev.key === "F8" || ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter")) {
        const b = appEl.querySelector('[data-act="settle"], [data-act="tab:pay"]');
        if (b && !b.disabled && !b.closest("[inert]")) { ev.preventDefault(); b.click(); return; }
      }

      // USB / Bluetooth keyboard-wedge barcode scanner detector (with optional AZERTY normalization)
      if (desktopPrefs.scanner?.enabled !== false) {
        const maxGap = Number(desktopPrefs.scanner?.maxIntervalMs || 90);
        const minLen = Number(desktopPrefs.scanner?.minLength || 4);
        const now = performance.now();
        if (now - scanLastAt > maxGap) scanBuf = "";
        if (ev.key === "Enter" && scanBuf.length >= minLen) {
          const code = normalizeScannedCode(scanBuf);
          scanBuf = "";
          ev.preventDefault();
          playTone("scan");
          api.barcode(code);
        } else if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
          scanBuf += ev.key;
          scanLastAt = now;
        }
      }
    }
  });

  // ── Host Modals (Merchant Sign-In [Password / SMS / QR], Shops, PIN, TPE, Remote Support) ──
  let phoneRequest = null;
  function cancelPhoneLogin() {
    const request = phoneRequest;
    if (!request) return;
    phoneRequest = null;
    clearTimeout(request.timer);
    Promise.resolve(api.merchantDeviceCancel(request.code)).catch(() => {});
  }
  window.addEventListener("pagehide", cancelPhoneLogin);

  function showPhoneLogin(body, retry, scope) {
    body.innerHTML = `
      <div class="phone-login">
        <canvas id="m-dev-qr" role="img" aria-label="QR code de connexion" class="hidden"></canvas>
        <div>
          <div class="phone-title">Scannez avec votre téléphone</div>
          <p class="sub">Vérifiez le code sur votre téléphone, puis choisissez « Autoriser cette caisse ».</p>
          <strong id="m-dev-code" aria-live="polite"></strong>
          <p id="m-dev-status" class="sub" role="status">Préparation du code…</p>
        </div>
      </div>
      <p class="phone-alt sub hidden">Sans caméra, saisissez ce code sur <b>caisse.bzh/auth/appareil</b>.</p>
      <div class="host-actions">
        <button type="button" class="host-btn host-btn-sec" id="m-cancel">Annuler</button>
        <button type="button" class="host-btn host-btn-pri hidden" id="m-dev-retry">Nouveau code</button>
      </div>`;
    body.querySelector("#m-cancel").onclick = closeModal;
    const again = body.querySelector("#m-dev-retry");
    again.onclick = retry;
    const canvas = body.querySelector("#m-dev-qr");
    const code = body.querySelector("#m-dev-code");
    const status = body.querySelector("#m-dev-status");
    const alternative = body.querySelector(".phone-alt");
    const request = { code: "", timer: null };
    phoneRequest = request;
    const fail = reason => {
      if (phoneRequest !== request) return;
      cancelPhoneLogin();
      canvas.classList.add("hidden");
      alternative.classList.add("hidden");
      code.textContent = "";
      body.querySelector(".phone-title").textContent = "Connexion par téléphone";
      body.querySelector(".phone-login p").classList.add("hidden");
      status.textContent = ({
        expired: "Ce code a expiré. Demandez un nouveau code.",
        denied: "La demande a été refusée sur le téléphone.",
        shop_unavailable: "Boutique inaccessible. Vérifiez le lien et le compte utilisé.",
        rate_limited: "Trop de demandes. Réessayez dans quelques minutes.",
      })[reason] || "Connexion interrompue. Vérifiez le réseau et demandez un nouveau code.";
      again.classList.remove("hidden");
    };
    (async () => {
      const start = await api.merchantDeviceStart(scope);
      if (phoneRequest !== request) return;
      if (!start?.ok) return fail(start?.error);
      request.code = start.userCode;
      const { size, bits } = start.qr;
      const unit = 5;
      canvas.width = canvas.height = (size + 8) * unit;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#000";
      for (let i = 0; i < bits.length; i++) {
        if (bits[i] === "1") ctx.fillRect((4 + i % size) * unit, (4 + Math.floor(i / size)) * unit, unit, unit);
      }
      canvas.classList.remove("hidden");
      alternative.classList.remove("hidden");
      code.textContent = start.userCode;
      status.textContent = "En attente de validation…";
      // Poll serially. A slow response must never overlap a second approval.
      const poll = async () => {
        if (phoneRequest !== request) return;
        try {
          const result = await api.merchantDevicePoll(request.code);
          if (phoneRequest !== request) return;
          if (result?.ok) {
            phoneRequest = null;
            closeModal();
            showToast(`Connecté · ${result.shopName || "caisse.bzh"}`);
          } else if (result?.status === "pending") {
            request.timer = setTimeout(poll, start.interval * 1000);
          } else fail(result?.status);
        } catch { fail("network"); }
      };
      request.timer = setTimeout(poll, start.interval * 1000);
    })().catch(() => fail("network"));
  }

  let modalOpener = null;
  function closeModal() {
    cancelPhoneLogin();
    modalEl.classList.add("hidden");
    modalEl.dataset.sensitive = "0";
    modalEl.replaceChildren();
    appEl.inert = false;
    if (registerBar) registerBar.inert = false;
    modalOpener?.focus({ preventScroll: true });
    modalOpener = null;
    updatePrivacyMask();
  }
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Tab" || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const dialog = modalEl.classList.contains("hidden") ? appEl.querySelector(".prism-dialog-surface") : modalEl;
    if (!dialog) return;
    const fields = [...dialog.querySelectorAll("button:enabled, input:enabled, select:enabled, textarea:enabled, a[href], [tabindex]")]
      .filter(el => el.tabIndex >= 0 && el.getClientRects().length);
    const at = fields.indexOf(document.activeElement);
    if (at < 0 || (ev.shiftKey ? at === 0 : at === fields.length - 1)) {
      ev.preventDefault();
      fields.at(ev.shiftKey ? -1 : 0)?.focus();
    }
  });
  modalEl.addEventListener("click", (ev) => {
    if (ev.target === modalEl) closeModal();
  });

  function showModal(html, { sensitive = false, onMount } = {}) {
    cancelPhoneLogin();
    if (modalEl.classList.contains("hidden")) modalOpener = document.activeElement;
    appEl.inert = true;
    if (registerBar) registerBar.inert = true;
    modalEl.dataset.sensitive = sensitive ? "1" : "0";
    modalEl.innerHTML = `<div class="host-card">${html}</div>`;
    modalEl.classList.remove("hidden");
    const card = modalEl.querySelector(".host-card");
    card.querySelector("h2").id = "host-title";
    modalEl.setAttribute("aria-labelledby", "host-title");
    updatePrivacyMask();
    onMount?.(card);
    if (card.isConnected && !card.contains(document.activeElement)) {
      card.tabIndex = -1;
      card.focus({ preventScroll: true });
    }
  }

  const registerBar = document.getElementById("register-bar");
  const publicationButton = document.getElementById("publication-open");
  let publicationScope = "";
  if (publicationButton) publicationButton.onclick = () => {
    const scope = publicationScope;
    if (!scope || publicationButton.disabled) return;
    showModal(`<div class="publication-head"><h2>Publication web</h2>
      <button type="button" class="host-btn host-btn-sec">Retour en caisse</button></div>
      <div class="publication-body"></div>`, { sensitive: true, onMount(card) {
      card.classList.add("publication-card");
      card.querySelector("button").onclick = closeModal;
      const root = card.querySelector(".publication-body").attachShadow({ mode: "open" });
      root.innerHTML = `<style>${window.publicationStyles}</style><div class="wp" id="wp-app">Chargement…</div>`;
      window.mountWebPublication(root, { shop: {} }, async (method, op, body) => {
        if (!card.isConnected || scope !== publicationScope || !navigator.onLine)
          return { ok: false, message: "Hors connexion. La publication nécessite une connexion." };
        const value = await api.webPublication(scope, method, op, body);
        return card.isConnected && scope === publicationScope ? value : { ok: false };
      });
    } });
  };
  const todayButton = document.getElementById("today-open");
  let todayScope = "";
  if (todayButton) todayButton.onclick = () => openToday(todayScope);

  function openToday(scope) {
    if (!scope || scope !== todayScope || todayButton.disabled) return;
    showModal(`
      <h2>À faire aujourd’hui</h2>
      <p class="sub" id="today-time">Lecture des tâches en cours…</p>
      <div class="today-list" aria-live="polite"></div>
      <div class="host-actions">
        <button type="button" class="host-btn host-btn-sec" id="today-refresh" disabled>Actualiser</button>
        <button type="button" class="host-btn host-btn-pri" id="today-close">Retour en caisse</button>
      </div>`, { onMount(card) {
        card.classList.add("today-card");
        const time = card.querySelector("#today-time");
        const list = card.querySelector(".today-list");
        const refresh = card.querySelector("#today-refresh");
        card.querySelector("#today-close").onclick = closeModal;
        refresh.onclick = () => openToday(scope);
        const current = () => card.isConnected && todayScope === scope;
        async function load() {
          let result;
          try { result = navigator.onLine === false ? { offline: true } : await api.merchantToday(scope); }
          catch { result = {}; }
          if (!current()) return;
          if (result.changed) { closeModal(); refreshIndicator(); return; }
          refresh.disabled = false;
          time.textContent = "";
          if (result.offline || !navigator.onLine) {
            list.textContent = "Hors connexion. Reconnectez la caisse puis actualisez.";
            return;
          }
          if (!result.rows?.length) {
            list.textContent = result.rows ? "Aucune rubrique accessible pour ce profil." : "Lecture impossible. Réessayez.";
            return;
          }
          time.textContent = "Actualisé à " + new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
          for (const row of result.rows) {
            const button = document.createElement("button");
            button.type = "button";
            button.disabled = !Number.isSafeInteger(row.count);
            button.className = "today-row" + (row.urgent ? " urgent" : "");
            button.innerHTML = "<strong></strong><small></small><b></b>";
            button.querySelector("strong").textContent = row.label;
            button.querySelector("small").textContent = row.hint;
            button.querySelector("b").textContent = button.disabled ? "—" : row.count;
            button.onclick = async () => {
              if (!current() || list.inert) return;
              list.inert = true;
              refresh.disabled = true;
              try {
                if (await api.openTodayModule(scope, row.key)) {
                  if (current()) closeModal();
                  return;
                }
              } catch { /* preserve the current ticket on a failed navigation */ }
              if (!current()) return;
              list.inert = false;
              refresh.disabled = false;
              time.textContent = "Ouverture impossible. Actualisez le volet.";
            };
            list.appendChild(button);
          }
        }
        void load();
      } });
  }

  const statusButton = document.getElementById("register-status") || document.createElement("button");
  if (!statusButton.isConnected) {
    statusButton.id = "register-status";
    statusButton.className = "hidden";
    statusButton.setAttribute("aria-live", "polite");
    document.body.appendChild(statusButton);
  }
  statusButton.onclick = () => openMerchantModal();
  async function refreshIndicator() {
    try {
      const st = await api.merchantStatus();
      const nextScope = st.active && api.webPublication && st.publicationScope || "";
      if (publicationScope !== nextScope) {
        publicationScope = nextScope;
        if (modalEl.querySelector(".publication-card")) closeModal();
        publicationButton?.classList.toggle("hidden", !nextScope);
        document.body.classList.toggle("has-publication", !!nextScope);
      }
      const sales = st.offlineSales;
      const scope = st.active && api.merchantToday && st.todayScope || "";
      if (scope !== todayScope) {
        todayScope = scope;
        if (modalEl.querySelector(".today-card")) closeModal();
        todayButton?.classList.toggle("hidden", !scope);
        document.body.classList.toggle("has-today", !!scope);
      }
      const reviews = (st.payments?.length || 0) + (sales?.held.length || 0);
      const text = [
        st.offline || navigator.onLine === false ? "Hors ligne" : st.syncing ? "Synchronisation…" : "En ligne",
        st.storageError && "Stockage indisponible",
        (st.offline || !navigator.onLine) && sales && (sales.ready ? "Vente possible" : "Encaissement indisponible"),
        sales?.pending.length && sales.pending.length + " vente(s) à envoyer",
        st.pendingQueue && st.pendingQueue + " en attente",
        st.pending?.some(r => r.error) && "Envoi refusé",
        reviews && reviews + " paiement(s) à vérifier",
      ].filter(Boolean).join(" · ");
      statusButton.classList.toggle("hidden", !st.active);
      document.body.classList.toggle("has-status", !!st.active);
      statusButton.classList.toggle("attention", !!(reviews || sales?.pending.length || st.pendingQueue || st.storageError || st.offline || !navigator.onLine));
      if (text !== statusButton.textContent) statusButton.textContent = text;
    } catch { /* The host may still be starting. */ }
  }
  window.addEventListener("online", refreshIndicator);
  window.addEventListener("offline", () => {
    if (modalEl.querySelector(".today-card")) openToday(todayScope);
    refreshIndicator();
  });
  setInterval(refreshIndicator, 4000);

  const opNames = { saveTicket: "Enregistrement", moveTicket: "Déplacement", voidTicket: "Annulation",
    settle: "Encaissement", concert: "Carte bancaire", refund: "Remboursement",
    refundLines: "Remboursement partiel", closeShift: "Clôture" };

  function offlineRows(sales) {
    if (!sales) return "";
    const labels = { cash: "Espèces", card: "Carte", cheque: "Chèque", mobile: "Mobile" };
    const accepted = sales.methods.filter(m => !["gift","deferred","alma","local_currency"].includes(m))
      .map(m => labels[m] || m).join(", ");
    const summary = sales.ready
      ? "Vente hors ligne autorisée jusqu’au " + new Date(sales.until).toLocaleString("fr-FR") + " · " + accepted
      : sales.reason;
    const rows = [...sales.held, ...sales.pending, ...sales.recent];
    const total = sales.pending.reduce((sum, r) => sum + r.cents, 0);
    return `<section class="recovery-list" aria-label="Ventes hors ligne">
      <strong>${escapeHtml(summary)}</strong>
      ${sales.pending.length ? "<p>À transmettre · " + (total / 100).toFixed(2).replace(".", ",") + " €</p>" : ""}
      ${sales.error ? "<p>Synchronisation interrompue · " + escapeHtml(sales.error) + "</p>" : ""}
      ${rows.map(r => {
        const state = r.status === "pending" ? "En attente d’envoi" :
          r.status === "held" ? "À vérifier dans le journal par le responsable · " + (r.reason || "") :
          r.status === "duplicate" ? "Déjà comptabilisée" : "Synchronisée";
        return `<div><strong>${escapeHtml(r.no)} · ${(r.cents / 100).toFixed(2).replace(".", ",")} €</strong>
          <small>${new Date(r.at).toLocaleString("fr-FR")} · ${escapeHtml(state)}${r.fiscalNo ? " · n° " + escapeHtml(r.fiscalNo) : ""}</small></div>`;
      }).join("")}</section>`;
  }

  function reviewRows(st) {
    const rows = [...(st.payments || []), ...(st.pending || [])];
    if (!rows.length && !st.storageError) return "";
    return `<section class="recovery-list" aria-label="Opérations en attente">
      ${st.storageError ? "<strong>Stockage indisponible. Gardez cette caisse ouverte et contactez le support.</strong>" : ""}
      ${rows.map(r => {
        const name = escapeHtml(opNames[r.op] || r.op);
        const reason = r.error === "operator" ? "Reconnectez l’opérateur d’origine" :
          r.error === "403" ? "Droits insuffisants" : r.error === "409" ? "Vérifiez le ticket dans le journal" :
          r.error ? "Envoi refusé (" + escapeHtml(r.error) + ")" : "En attente d’envoi";
        const amount = r.cents ? " · " + (r.cents / 100).toFixed(2).replace(".", ",") + " €" : "";
        return `<div><strong>${name}${amount}</strong> · ${escapeHtml(r.ticket || r.reference || "")}
          <small>${new Date(r.at).toLocaleString("fr-FR")} · ${r.id ? "Vérifiez le terminal et le journal" : reason}</small>
          ${r.rejectedId ? '<button class="host-btn host-btn-sec" data-archive="' + escapeHtml(r.rejectedId) + '">Vérifier le refus</button>' : ""}
          ${r.id ? '<button class="host-btn host-btn-sec" data-review="' + escapeHtml(r.id) + '">Vérifier</button>' : ""}</div>`;
      }).join("")}</section>`;
  }

  async function openMerchantModal(initialTab = "password") {
    const st = await api.merchantStatus();
    if (st?.active) {
      showModal(`
        <h2>Compte commerçant</h2>
        <p class="sub">Boutique active : <strong>${escapeHtml(st.shopName || st.shopId)}</strong>${st.staffName ? ` · Opérateur : ${escapeHtml(st.staffName)}` : ""}${st.offline ? " · <strong>Hors ligne</strong>" : " · En direct"}${st.pendingQueue ? ` · ${st.pendingQueue} en attente` : ""}</p>
        ${offlineRows(st.offlineSales)}
        ${reviewRows(st)}
        <div class="host-actions" style="justify-content:space-between;flex-wrap:wrap;">
          <button type="button" class="host-btn host-btn-sec" id="m-sync">Synchroniser</button>
          <div style="display:flex;gap:8px;">
            ${(st.shops || []).length > 1 ? '<button type="button" class="host-btn host-btn-sec" id="m-shops">Changer de boutique</button>' : ""}
            <button type="button" class="host-btn host-btn-danger" id="m-logout">Déconnexion</button>
            <button type="button" class="host-btn host-btn-pri" id="m-close">Fermer</button>
          </div>
        </div>
      `, {
        onMount(card) {
          card.querySelector("#m-close").onclick = closeModal;
          card.querySelector("#m-sync").onclick = async event => {
            event.currentTarget.disabled = true;
            await api.merchantRefresh();
            await refreshIndicator();
            if (card.isConnected) openMerchantModal();
          };
          for (const button of card.querySelectorAll("[data-archive]")) {
            button.onclick = () => {
              const row = st.pending.find(r => r.rejectedId === button.dataset.archive);
              showModal(`<h2>Ticket refusé · ${escapeHtml(row.ticket)}</h2>
                <p>Comparez ce ticket au journal avant de l’écarter. Le brouillon restera archivé sur cet appareil et ne sera plus envoyé.</p>
                <div class="host-actions"><button class="host-btn host-btn-sec" id="back">Retour</button>
                <button class="host-btn host-btn-danger" id="archive">J’ai vérifié, archiver le refus</button></div>`, {
                sensitive: true,
                onMount(dialog) {
                  dialog.querySelector("#back").onclick = () => openMerchantModal();
                  dialog.querySelector("#archive").onclick = async event => {
                    event.currentTarget.disabled = true;
                    if (!await api.merchantReviewed("draft:" + row.rejectedId)) showToast("Archivage impossible.");
                    await refreshIndicator();
                    openMerchantModal();
                  };
                },
              });
            };
          }
          for (const button of card.querySelectorAll("[data-review]")) {
            button.onclick = () => {
              const payment = st.payments.find(p => p.id === button.dataset.review);
              showModal(`<h2>Vérifier le règlement</h2>
                <p>${escapeHtml(opNames[payment.op])} · ${escapeHtml(payment.reference)}
                ${payment.cents ? (payment.cents / 100).toFixed(2).replace(".", ",") + " €" : ""}</p>
                <p>Comparez le ticket du terminal et le journal fiscal. Si le client a été débité, ne relancez pas le paiement.</p>
                <p>Lever le blocage autorise une nouvelle tentative. Cette action ne débite rien et ne valide aucune vente.</p>
                <div class="host-actions"><button class="host-btn host-btn-sec" id="back">Retour</button>
                <button class="host-btn host-btn-danger" id="resolve">J’ai vérifié, lever le blocage</button></div>`, {
                sensitive: true,
                onMount(dialog) {
                  dialog.querySelector("#back").onclick = () => openMerchantModal();
                  dialog.querySelector("#resolve").onclick = async event => {
                    event.currentTarget.disabled = true;
                    if (!await api.merchantReviewed(payment.id)) showToast("Vérification impossible. Actualisez la caisse.");
                    await refreshIndicator();
                    openMerchantModal();
                  };
                },
              });
            };
          }
          card.querySelector("#m-logout").onclick = async () => { closeModal(); await api.merchantSignOut(); };
          const sh = card.querySelector("#m-shops");
          if (sh) sh.onclick = () => openShopsModal(st.shops || []);
        },
      });
      return;
    }

    showModal(`
      <div class="login-head">
        <h2>Connexion<span> caisse.bzh</span></h2>
        ${api.merchantShopLink ? '<button type="button" class="host-btn host-btn-sec" id="m-link">Lien boutique</button>' : ""}
      </div>
      <p class="sub">Sur un poste partagé, déconnectez-vous en fin de service.</p>
      <div class="host-tabs">
        <button type="button" data-tab="password" class="${initialTab === "password" ? "active" : ""}">Mot de passe</button>
        <button type="button" data-tab="otp" class="${initialTab === "otp" ? "active" : ""}">Code SMS</button>
        <button type="button" data-tab="device" class="${initialTab === "device" ? "active" : ""}">Téléphone</button>
      </div>
      <div id="m-body"></div>
      <div id="m-err" class="host-error hidden" role="alert"></div>
    `, {
      sensitive: true,
      onMount(card) {
        const body = card.querySelector("#m-body");
        const err = card.querySelector("#m-err");
        const setErr = (m) => {
          if (!m) { err.classList.add("hidden"); return; }
          err.textContent = m;
          err.classList.remove("hidden");
        };

        const linkButton = card.querySelector("#m-link");
        const tabs = card.querySelector(".host-tabs");
        let shopScope = "";
        let activeTab = initialTab;
        if (linkButton) linkButton.onclick = () => {
          if (body.querySelector("#m-submit:disabled, #m-otp-btn:disabled")) return;
          cancelPhoneLogin();
          setErr("");
          linkButton.classList.add("hidden");
          tabs.classList.add("hidden");
          body.innerHTML = `
            <div class="host-field">
              <label for="m-shop-url">Lien de la caisse</label>
              <input id="m-shop-url" type="url" autocomplete="off" spellcheck="false" maxlength="128"
                placeholder="https://caisse.bzh/app/s/…/pos" aria-describedby="m-shop-help">
            </div>
            <p class="sub" id="m-shop-help">Collez le lien de votre boutique, puis connectez-vous avec l’adresse connue de votre équipe.</p>
            <div class="host-actions">
              <button type="button" class="host-btn host-btn-sec" id="m-back">Retour</button>
              ${shopScope ? '<button type="button" class="host-btn host-btn-sec" id="m-clear">Retirer</button>' : ""}
              <button type="button" class="host-btn host-btn-pri" id="m-apply">Utiliser le lien</button>
            </div>`;
          const input = body.querySelector("#m-shop-url");
          if (shopScope) input.value = "https://caisse.bzh/app/s/" + shopScope + "/pos";
          input.focus();
          input.select();
          const done = (scope) => {
            shopScope = scope;
            linkButton.textContent = scope ? "Boutique · " + scope : "Lien boutique";
            linkButton.title = scope ? "Modifier la boutique " + scope : "Ouvrir une boutique par lien";
            linkButton.classList.remove("hidden");
            tabs.classList.remove("hidden");
            renderTab(activeTab);
          };
          body.querySelector("#m-back").onclick = () => done(shopScope);
          const clear = body.querySelector("#m-clear");
          if (clear) clear.onclick = () => done("");
          const apply = async () => {
            const scope = await api.merchantShopLink(input.value).catch(() => null);
            if (!input.isConnected) return;
            if (scope) return done(scope);
            setErr("Utilisez le lien de la caisse au format https://caisse.bzh/app/s/…/pos.");
            input.focus();
          };
          body.querySelector("#m-apply").onclick = apply;
          input.onkeydown = e => { if (e.key === "Enter") apply(); };
        };

        const renderTab = (tab) => {
          activeTab = tab;
          cancelPhoneLogin();
          setErr("");
          card.querySelectorAll(".host-tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));

          if (tab === "password") {
            body.innerHTML = `
              <div class="host-field"><label for="m-email">E-mail</label><input id="m-email" type="email" autocomplete="username" placeholder="boutique@exemple.fr"></div>
              <div class="host-field"><label for="m-pass">Mot de passe</label><input id="m-pass" type="password" autocomplete="current-password"></div>
              <div class="host-actions">
                <button type="button" class="host-btn host-btn-sec" id="m-cancel">Annuler</button>
                <button type="button" class="host-btn host-btn-pri" id="m-submit">Se connecter</button>
              </div>`;
            const email = body.querySelector("#m-email");
            const pass = body.querySelector("#m-pass");
            const btn = body.querySelector("#m-submit");
            email.focus();
            body.querySelector("#m-cancel").onclick = closeModal;
            const submit = async () => {
              if (btn.disabled) return;
              btn.disabled = true; setErr("");
              btn.textContent = "Ouverture de la boutique…";
              const res = await api.merchantLogin(email.value.trim(), pass.value, shopScope).catch(() => null);
              btn.disabled = false;
              btn.textContent = "Se connecter";
              if (res?.ok) { closeModal(); showToast(`Connecté · ${res.shopName || "caisse.bzh"}`); }
              else setErr(res?.message || res?.error || "E-mail ou mot de passe refusé");
            };
            btn.onclick = submit;
            pass.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
          } else if (tab === "otp") {
            let challengeId = "";
            body.innerHTML = `
              <div class="host-field"><label for="m-phone">Numéro de mobile</label><input id="m-phone" type="tel" placeholder="06 12 34 56 78"></div>
              <div class="host-field hidden" id="m-code-wrap"><label for="m-otp">Code reçu par SMS (6 chiffres)</label><input id="m-otp" inputmode="numeric" maxlength="6" placeholder="123456"></div>
              <div class="host-actions">
                <button type="button" class="host-btn host-btn-sec" id="m-cancel">Annuler</button>
                <button type="button" class="host-btn host-btn-pri" id="m-otp-btn">Recevoir un code</button>
              </div>`;
            const phone = body.querySelector("#m-phone");
            const codeWrap = body.querySelector("#m-code-wrap");
            const otp = body.querySelector("#m-otp");
            const btn = body.querySelector("#m-otp-btn");
            phone.focus();
            body.querySelector("#m-cancel").onclick = closeModal;
            btn.onclick = async () => {
              btn.disabled = true; setErr("");
              if (!challengeId) {
                const r = await api.merchantOtpRequest(phone.value.trim());
                btn.disabled = false;
                if (r?.ok && r.challengeId) {
                  challengeId = r.challengeId;
                  codeWrap.classList.remove("hidden");
                  btn.textContent = "Valider le code";
                  otp.focus();
                } else setErr(r?.error || "Envoi du SMS impossible");
              } else {
                const r = await api.merchantOtpVerify(challengeId, otp.value.trim(), shopScope);
                btn.disabled = false;
                if (r?.ok) { closeModal(); showToast(`Connecté · ${r.shopName || "caisse.bzh"}`); }
                else setErr(r?.error || "Code invalide");
              }
            };
          } else if (tab === "device") {
            showPhoneLogin(body, () => renderTab("device"), shopScope);
          }
        };

        card.querySelectorAll(".host-tabs button").forEach((b) => {
          b.onclick = () => renderTab(b.dataset.tab);
        });
        renderTab(initialTab);
      },
    });
  }

  function openShopsModal(shops) {
    showModal(`
      <h2>Changer de boutique</h2>
      <p class="sub">Sélectionnez l’établissement à charger dans la caisse.</p>
      <div class="host-list" id="s-list"></div>
      <div class="host-actions"><button type="button" class="host-btn host-btn-sec" id="s-cancel">Annuler</button></div>
    `, {
      onMount(card) {
        card.querySelector("#s-cancel").onclick = closeModal;
        const list = card.querySelector("#s-list");
        for (const s of shops) {
          const b = document.createElement("button");
          b.type = "button";
          b.textContent = s.name || s.id;
          b.onclick = async () => {
            closeModal();
            const r = await api.merchantSwitchShop(s.id);
            showToast(r?.ok ? `Boutique · ${s.name || s.id}` : "Impossible de changer de boutique");
          };
          list.appendChild(b);
        }
      },
    });
  }

  function openPinModal() {
    showModal(`
      <h2>Code PIN opérateur</h2>
      <p class="sub">Saisissez le code PIN à 4 chiffres de l’opérateur.</p>
      <div class="host-field"><label for="p-pin">Code PIN</label><input id="p-pin" type="password" inputmode="numeric" maxlength="4" placeholder="••••"></div>
      <div id="p-err" class="host-error hidden"></div>
      <div class="host-actions">
        <button type="button" class="host-btn host-btn-sec" id="p-cancel">Annuler</button>
        <button type="button" class="host-btn host-btn-pri" id="p-ok">Valider</button>
      </div>
    `, {
      sensitive: true,
      onMount(card) {
        const pin = card.querySelector("#p-pin");
        const err = card.querySelector("#p-err");
        pin.focus();
        card.querySelector("#p-cancel").onclick = closeModal;
        const go = async () => {
          const r = await api.merchantSwitchPin(pin.value.trim());
          if (r?.ok) { closeModal(); showToast("Opérateur mis à jour"); }
          else { err.textContent = "Code PIN invalide"; err.classList.remove("hidden"); }
        };
        card.querySelector("#p-ok").onclick = go;
        pin.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
      },
    });
  }

  async function openTpeModal() {
    const cfg = await api.tpeGet();
    showModal(`
      <h2>Terminal de paiement (Concert LAN)</h2>
      <p class="sub">Configuration locale TCP (protocole Concert V3 / Caisse-AP sur réseau privé).</p>
      <div class="host-field"><label><input type="checkbox" id="t-en" ${cfg.enabled ? "checked" : ""} style="width:auto;margin-right:8px;">Activer le terminal LAN</label></div>
      <div class="host-field"><label for="t-host">Adresse IPv4 locale</label><input id="t-host" value="${escapeHtml(cfg.host || "")}" placeholder="192.168.1.50"></div>
      <div class="host-field"><label for="t-port">Port TCP</label><input id="t-port" type="number" value="${Number(cfg.port || 8888)}"></div>
      <div class="host-field"><label for="t-till">N° caisse</label><input id="t-till" value="${escapeHtml(cfg.till || "01")}" maxlength="4"></div>
      <div class="host-actions">
        <button type="button" class="host-btn host-btn-sec" id="t-probe">Tester liaison</button>
        <button type="button" class="host-btn host-btn-sec" id="t-sim">Simuler 12,50 €</button>
        <button type="button" class="host-btn host-btn-sec" id="t-cancel">Fermer</button>
        <button type="button" class="host-btn host-btn-pri" id="t-save">Enregistrer</button>
      </div>
    `, {
      onMount(card) {
        card.querySelector("#t-cancel").onclick = closeModal;
        card.querySelector("#t-probe").onclick = async () => {
          const btn = card.querySelector("#t-probe");
          const host = card.querySelector("#t-host").value.trim();
          const port = Number(card.querySelector("#t-port").value || 8888);
          btn.disabled = true;
          try {
            const r = await api.tpeProbe?.(host, port);
            if (r?.ok) {
              playTone("scan");
              showToast(`TPE joignable sur ${host}:${port}`);
            } else {
              playTone("error");
              showToast(`TPE injoignable : ${r?.error || "échec connexion"}`);
            }
          } finally {
            btn.disabled = false;
          }
        };
        card.querySelector("#t-sim").onclick = async () => {
          const r = await api.tpeSimulate(1250, 0);
          showToast(`Concert simulation : ${r?.state || "ok"}`);
        };
        card.querySelector("#t-save").onclick = async () => {
          await api.tpeSave({
            enabled: card.querySelector("#t-en").checked,
            host: card.querySelector("#t-host").value.trim(),
            port: Number(card.querySelector("#t-port").value || 8888),
            till: card.querySelector("#t-till").value.trim() || "01",
          });
          closeModal();
          showToast("Terminal enregistré");
        };
      },
    });
  }

  let latestRemoteState = { active: false };
  function openRemoteSupportModal() {
    if (latestRemoteState.active) {
      showModal(`
        <h2>Code d’assistance</h2>
        <div class="host-code">${escapeHtml(latestRemoteState.code || "…")}</div>
        <p class="sub">${latestRemoteState.peerConnected
          ? `Connecté avec ${escapeHtml(latestRemoteState.agentName || "le support")}.`
          : "Communiquez ce code au support sur manage.inklura.fr (valide 10 min)."}</p>
        <div class="host-actions">
          <button type="button" class="host-btn host-btn-danger" id="rs-stop">Arrêter la session</button>
          <button type="button" class="host-btn host-btn-pri" id="rs-hide">Masquer</button>
        </div>
      `, {
        onMount(card) {
          card.querySelector("#rs-hide").onclick = closeModal;
          card.querySelector("#rs-stop").onclick = async () => { closeModal(); await api.remoteSupportStop(); };
        },
      });
      return;
    }
    showModal(`
      <h2>Assistance à distance</h2>
      <p class="sub">Partagez la fenêtre caisse.bzh avec le support Inklura. Vous verrez le curseur du technicien en direct et pourrez couper le partage à tout moment.</p>
      <div class="host-radio">
        <label><input type="radio" name="rs-mode" value="view" checked> Voir uniquement (recommandé)</label>
        <label><input type="radio" name="rs-mode" value="control"> Voir et autoriser le contrôle distant</label>
      </div>
      <p class="sub">Les champs mot de passe et code PIN restent automatiquement masqués.</p>
      <div class="host-actions">
        <button type="button" class="host-btn host-btn-sec" id="rs-cancel">Annuler</button>
        <button type="button" class="host-btn host-btn-pri" id="rs-go">Générer un code</button>
      </div>
    `, {
      onMount(card) {
        card.querySelector("#rs-cancel").onclick = closeModal;
        card.querySelector("#rs-go").onclick = async () => {
          const allow = card.querySelector('input[name="rs-mode"]:checked')?.value === "control";
          card.querySelector("#rs-go").disabled = true;
          const res = await api.remoteSupportStart(allow);
          if (!card.isConnected || modalEl.classList.contains("hidden")) {
            if (res?.ok) await api.remoteSupportStop();
            return;
          }
          if (res?.ok) {
            latestRemoteState = res;
            openRemoteSupportModal();
          } else {
            closeModal();
          }
        };
      },
    });
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // ── Remote Support Banner + 60fps ManageCollab Cursor Overlay + WebRTC ──
  const ctx = rsCanvas.getContext("2d");
  const overlayState = { cursor: null, ripples: [], annotations: [], raf: 0 };
  let rtcPc = null;
  let rtcStream = null;

  function resizeOverlayCanvas() {
    const dpr = window.devicePixelRatio || 1;
    rsCanvas.width = Math.max(1, Math.round(window.innerWidth * dpr));
    rsCanvas.height = Math.max(1, Math.round(window.innerHeight * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function drawOverlay() {
    overlayState.raf = 0;
    const now = performance.now();
    const w = window.innerWidth;
    const h = window.innerHeight;
    ctx.clearRect(0, 0, w, h);

    overlayState.annotations = overlayState.annotations.filter((a) => now - a.at < a.ttlMs);
    for (const a of overlayState.annotations) {
      const alpha = Math.max(0, 1 - (now - a.at) / a.ttlMs);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = a.color || "#0369a1";
      ctx.lineWidth = 3.5;
      ctx.lineCap = "round";
      const x1 = a.x1 * w, y1 = a.y1 * h, x2 = a.x2 * w, y2 = a.y2 * h;
      if (a.kind === "rect") {
        ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
      } else if (a.kind === "circle") {
        ctx.beginPath();
        ctx.arc(x1, y1, Math.hypot(x2 - x1, y2 - y1), 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      ctx.restore();
    }

    overlayState.ripples = overlayState.ripples.filter((r) => now - r.at < 520);
    for (const r of overlayState.ripples) {
      const t = (now - r.at) / 520;
      ctx.save();
      ctx.globalAlpha = 1 - t;
      ctx.strokeStyle = r.color || "#0369a1";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(r.x * w, r.y * h, 8 + t * 28, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    const c = overlayState.cursor;
    if (c && c.visible && now - c.at < 12_000) {
      const px = c.x * w, py = c.y * h;
      ctx.save();
      if (c.laser) {
        ctx.fillStyle = "rgba(239, 68, 68, 0.28)";
        ctx.beginPath(); ctx.arc(px, py, 16, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = "#ef4444";
        ctx.beginPath(); ctx.arc(px, py, 6, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.fillStyle = c.color || "#0369a1";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px, py); ctx.lineTo(px, py + 19); ctx.lineTo(px + 5.5, py + 14.5); ctx.lineTo(px + 13.5, py + 14.5);
        ctx.closePath(); ctx.fill(); ctx.stroke();
      }
      if (c.name) {
        ctx.font = '600 12px "Instrument Sans", sans-serif';
        const tw = ctx.measureText(c.name).width;
        const bx = px + 14, by = py + 16, bw = tw + 14, bh = 22;
        ctx.fillStyle = c.color || "#0369a1";
        ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 999); ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.fillText(c.name, bx + 7, by + 15);
      }
      ctx.restore();
    }

    if (overlayState.annotations.length || overlayState.ripples.length || (c && c.visible && now - c.at < 12_000)) {
      overlayState.raf = requestAnimationFrame(drawOverlay);
    }
  }

  function kickOverlayDraw() {
    if (!overlayState.raf) overlayState.raf = requestAnimationFrame(drawOverlay);
  }

  let rtcGeneration = 0;
  function stopWebRtc() {
    rtcGeneration++;
    try { rtcPc?.close(); } catch {}
    rtcPc = null;
    if (rtcStream) {
      for (const tr of rtcStream.getTracks()) try { tr.stop(); } catch {}
      rtcStream = null;
    }
  }

  async function startWebRtc(iceServers) {
    stopWebRtc();
    const generation = rtcGeneration;
    try {
      const sourceId = await api.remoteSupportMediaSource();
      if (!sourceId || generation !== rtcGeneration) return;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          mandatory: {
            chromeMediaSource: "desktop",
            chromeMediaSourceId: sourceId,
            maxWidth: 1440,
            maxHeight: 900,
            maxFrameRate: 24,
          },
        },
      });
      if (generation !== rtcGeneration) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      rtcStream = stream;
      rtcPc = new RTCPeerConnection({ iceServers: Array.isArray(iceServers) ? iceServers : [] });
      updatePrivacyMask();
      for (const track of rtcStream.getVideoTracks()) rtcPc.addTrack(track, rtcStream);
      rtcPc.onicecandidate = (ev) => {
        if (generation === rtcGeneration && ev.candidate?.candidate) {
          api.remoteSupportSignal({
            type: "rtc_ice",
            candidate: ev.candidate.candidate,
            sdpMid: ev.candidate.sdpMid || "",
            sdpMLineIndex: ev.candidate.sdpMLineIndex || 0,
          });
        }
      };
      rtcPc.onconnectionstatechange = () => {
        if (generation !== rtcGeneration) return;
        api.remoteSupportSignal({ type: "rtc_state", state: rtcPc?.connectionState || "closed" });
      };
      const offer = await rtcPc.createOffer();
      if (generation !== rtcGeneration) return;
      await rtcPc.setLocalDescription(offer);
      if (generation !== rtcGeneration) return;
      api.remoteSupportSignal({ type: "rtc_offer", sdp: offer.sdp });
    } catch {
      if (generation === rtcGeneration) stopWebRtc();
    }
  }

  rsBannerToggle.onclick = () => api.remoteSupportToggleControl(!latestRemoteState.controlGranted);
  rsBannerStop.onclick = () => api.remoteSupportStop();

  const healthToggle = document.getElementById("rs-health-toggle");
  const healthPanel = document.getElementById("rs-health");
  healthToggle.onclick = () => { healthPanel.hidden = !healthPanel.hidden; };
  api.onRemoteState((st) => {
    healthToggle.hidden = !st?.health;
    healthPanel.textContent = st?.health || "";
    if (!st?.health) healthPanel.hidden = true;
    latestRemoteState = st || { active: false };
    document.body.classList.toggle("rs-active", !!st?.active);
    rsBanner.classList.toggle("hidden", !st?.active);
    rsCanvas.classList.toggle("hidden", !st?.active);
    if (st?.active) {
      resizeOverlayCanvas();
      const peer = st.peerConnected ? (st.agentName || "Support connecté") : `Code ${st.code || "…"}`;
      const mode = st.masked ? "Masqué" : st.controlGranted ? "Contrôle actif" : "Voir uniquement";
      rsBannerText.textContent = `Assistance à distance · ${peer} · ${mode}`;
      rsBannerToggle.textContent = st.controlGranted ? "Passer en Voir uniquement" : "Autoriser le contrôle";
      if (st.peerConnected && !modalEl.classList.contains("hidden") && modalEl.textContent.includes(st.code)) {
        closeModal();
      }
    } else {
      if (modalEl.querySelector("#rs-stop")) closeModal();
      rsBannerText.textContent = "";
      stopWebRtc();
    }
  });

  api.onRemoteOverlay(async (ev) => {
    if (!ev) return;
    if (ev.type === "health" && !healthToggle.hidden) healthPanel.textContent = ev.text;
    if (ev.type === "cursor") {
      overlayState.cursor = { ...ev, at: performance.now() };
      if (ev.click) overlayState.ripples.push({ x: ev.x, y: ev.y, color: ev.color, at: performance.now() });
      kickOverlayDraw();
    } else if (ev.type === "annotate") {
      overlayState.annotations.push({ ...ev, at: performance.now() });
      kickOverlayDraw();
    } else if (ev.type === "clear" || ev.type === "stop") {
      overlayState.cursor = null;
      overlayState.ripples = [];
      overlayState.annotations = [];
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      stopWebRtc();
    } else if (ev.type === "start_webrtc") {
      startWebRtc(ev.iceServers);
    } else if (ev.type === "rtc_answer" && rtcPc && ev.sdp) {
      try { await rtcPc.setRemoteDescription({ type: "answer", sdp: ev.sdp }); } catch {}
    } else if (ev.type === "rtc_ice" && rtcPc && ev.candidate) {
      try { await rtcPc.addIceCandidate({ candidate: ev.candidate, sdpMid: ev.sdpMid, sdpMLineIndex: ev.sdpMLineIndex }); } catch {}
    }
  });

  api.onFrame((frame) => mountFrame(frame));
  api.onToast((msg) => {
    const text = String(msg || "");
    if (/ticket envoyé|ticket imprimé|vente validée/i.test(text)) playTone("sale");
    else if (/échec|introuvable|impossible|erreur/i.test(text)) playTone("error");
    showToast(text);
  });
  api.onTheme?.((theme) => {
    currentTheme = theme === "dark" ? "dark" : "light";
    document.body.classList.toggle("dark", currentTheme === "dark");
    prevMainTuple = null;
    prevDialogTuple = null;
    api.resize({ width: window.innerWidth, dark: currentTheme === "dark" });
  });
  api.onPrefs?.((prefs) => applyDesktopPrefs(prefs));

  const kioskPrefsBtn = document.getElementById("kiosk-prefs");
  const kioskExitBtn = document.getElementById("kiosk-exit");
  if (kioskPrefsBtn) kioskPrefsBtn.onclick = () => api.openPreferences?.("general");
  if (kioskExitBtn) kioskExitBtn.onclick = () => api.exitKiosk?.();
  api.onModal(async (modal) => {
    if (modal === "merchant" || modal === "sync") openMerchantModal();
    else if (modal === "shops") {
      const st = await api.merchantStatus();
      if (st?.active && (st.shops || []).length > 1) openShopsModal(st.shops);
      else openMerchantModal();
    } else if (modal === "pin") openPinModal();
    else if (modal === "tpe") openTpeModal();
    else if (modal === "remote-support") openRemoteSupportModal();
  });

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    if (latestRemoteState.active) resizeOverlayCanvas();
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      api.resize({ width: window.innerWidth, dark: currentTheme === "dark" });
    }, 120);
  });

  // Boot the Pure AOT native worker immediately in the saved theme
  (async () => {
    try {
      const res = await api.boot({ width: window.innerWidth, dark: false });
      if (res?.prefs) applyDesktopPrefs(res.prefs);
      if (res?.theme === "dark") {
        currentTheme = "dark";
        document.body.classList.add("dark");
      }
      if (res?.images) embeddedImages = res.images;
      if (res?.frame) mountFrame(res.frame);
      if (res?.startTabAct) {
        setTimeout(() => {
          const tabBtn = appEl.querySelector(`[data-act="${res.startTabAct}"]`);
          if (tabBtn && !tabBtn.closest("[inert]")) tabBtn.click();
        }, 60);
      }
      refreshIndicator();
    } catch (err) {
      splashEl.innerHTML = `<div class="splash-card"><div class="splash-mark">caisse.bzh</div><p class="sub" style="margin-top:12px;color:#b91c1c;">Erreur démarrage AOT : ${escapeHtml(err?.message || err)}</p></div>`;
    }
  })();
})();

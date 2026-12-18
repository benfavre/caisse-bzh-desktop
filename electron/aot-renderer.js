// aot-renderer.js — Pure local PRISM AOT frame renderer for Electron.
// Renders decoded PRISM trees with focused-input preservation, debounced edit
// coalescing, SVG + embedded/remote photos, barcode wedge, native host modals,
// and 60fps ManageCollab Remote Support cursor/laser/ink overlay + WebRTC.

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

  let embeddedImages = {};
  let currentModel = null;
  let toastTimer = null;

  // Input debounce & focus preservation state
  let bufferedInputEl = null;
  let bufferedTimer = null;
  let bufferedValue = null;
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

  function clearBufferedEdit() {
    clearTimeout(bufferedTimer);
    bufferedTimer = null;
    bufferedInputEl = null;
    bufferedValue = null;
  }

  async function flushBufferedEdit() {
    if (bufferedValue === null || !bufferedInputEl) return;
    const el = bufferedInputEl;
    const val = bufferedValue;
    const idx = Number(el.dataset.prismIndex ?? -1);
    clearBufferedEdit();
    if (idx >= 0) {
      await api.action(idx, val);
    }
  }

  function scheduleInput(el, value) {
    if (bufferedInputEl && bufferedInputEl !== el && bufferedValue !== null) {
      flushBufferedEdit();
    }
    bufferedInputEl = el;
    bufferedValue = value;
    clearTimeout(bufferedTimer);
    const searchLike = el.type === "search" || (el.id || "").includes("search") || (el.placeholder || "").toLowerCase().includes("recherch");
    const delay = value === "" ? 60 : searchLike ? 150 : 85;
    bufferedTimer = setTimeout(() => { flushBufferedEdit(); }, delay);
  }

  function argbToCssColor(val) {
    return String(val).replace(/#([0-9a-fA-F]{2})([0-9a-fA-F]{6})\b/g, (_m, a, rgb) => `#${rgb}${a}`);
  }

  function applyStyle(el, styleObj) {
    if (!styleObj || typeof styleObj !== "object") {
      el.removeAttribute("style");
      return;
    }
    let css = "";
    let hasBorder = false, hasBorderTop = false, hasBorderBottom = false, hasBorderLeft = false, hasBorderRight = false;
    let elevation = 0, shadowColor = "";
    let isGrid = styleObj.display === "grid";
    let hasWeights = false;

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
      if (k === "border-width" && v !== "0" && v !== "0px") hasBorder = true;
      else if (k === "border-top-width" && v !== "0" && v !== "0px") hasBorderTop = true;
      else if (k === "border-bottom-width" && v !== "0" && v !== "0px") hasBorderBottom = true;
      else if (k === "border-left-width" && v !== "0" && v !== "0px") hasBorderLeft = true;
      else if (k === "border-right-width" && v !== "0" && v !== "0px") hasBorderRight = true;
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
    if (el.getAttribute("style") !== css) el.setAttribute("style", css);
  }

  function imageUrlFor(key) {
    if (!key) return "";
    if (embeddedImages[key]) return `data:image/jpeg;base64,${embeddedImages[key]}`;
    if (key.startsWith("https://caisse.bzh/")) return key;
    return "";
  }

  function renderNode(tuple, inSvg = false, focusedKey = null, focusedEl = null) {
    if (typeof tuple === "string") return document.createTextNode(tuple);
    if (!Array.isArray(tuple)) return document.createTextNode("");

    const tag = String(tuple[0] || "div");
    const attrs = tuple[1] && typeof tuple[1] === "object" ? tuple[1] : {};
    const kids = Array.isArray(tuple[2]) ? tuple[2] : [];
    const index = typeof tuple[3] === "number" ? tuple[3] : -1;
    const style = tuple[4];
    const mode = tuple[5];
    const isSvg = inSvg || tag === "svg";

    // Preserve currently focused input/textarea DOM node in place across frame updates
    if (!isSvg && (tag === "input" || tag === "textarea")) {
      const key = inputIdentity(attrs, index);
      let el;
      const reusingFocused = focusedEl && focusedKey === key;
      if (reusingFocused) {
        el = focusedEl;
      } else {
        el = document.createElement(tag);
        el.dataset.prismInputKey = key;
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
      }
      el.dataset.prismIndex = String(index);
      if (attrs.id) el.id = attrs.id;
      if (attrs.class !== undefined) el.className = attrs.class;
      if (tag === "input") el.type = attrs.type || "text";
      if (attrs.placeholder !== undefined) el.placeholder = attrs.placeholder;
      el.disabled = index < 0 || "disabled" in attrs;
      if (attrs["aria-label"]) el.setAttribute("aria-label", attrs["aria-label"]);
      applyStyle(el, style);
      const desired = String(attrs.value ?? "");
      if (!(reusingFocused && bufferedInputEl === el && bufferedValue !== null) && el.value !== desired) {
        el.value = desired;
      }
      return el;
    }

    if (mode === "compact-text-1") {
      const wrap = document.createElement("div");
      wrap.className = (attrs.class ? attrs.class + " " : "") + "compact-rows";
      applyStyle(wrap, style);
      for (const row of kids) {
        if (!Array.isArray(row)) continue;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "compact-row";
        btn.textContent = String(row[1] ?? "");
        if (row[2]) btn.setAttribute("aria-label", String(row[2]));
        const rIdx = typeof row[3] === "number" ? row[3] : -1;
        btn.disabled = rIdx < 0;
        if (rIdx >= 0) {
          btn.addEventListener("click", async () => {
            await flushBufferedEdit();
            api.action(rIdx, null);
          });
        }
        wrap.appendChild(btn);
      }
      return wrap;
    }

    const el = isSvg && SVG_TAGS.has(tag)
      ? document.createElementNS(SVG_NS, tag)
      : document.createElement(tag === "main" || tag === "section" || tag === "header" || tag === "nav" || tag === "button" || tag === "span" || tag === "p" || tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4" || tag === "ul" || tag === "li" || tag === "label" || tag === "select" || tag === "option" || tag === "div" ? tag : "div");

    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null) continue;
      if (k === "disabled") {
        if ("disabled" in el) el.disabled = true;
        else el.setAttribute("disabled", "");
      } else if (k === "class" && !isSvg) {
        el.className = String(v);
      } else if (k === "value" && tag === "option") {
        el.value = String(v);
      } else if (!k.startsWith("on")) {
        el.setAttribute(k, String(v));
      }
    }
    if (!isSvg) applyStyle(el, style);

    if (attrs["data-image"]) {
      const src = imageUrlFor(String(attrs["data-image"]));
      if (src) {
        const img = document.createElement("img");
        img.className = "prism-img";
        img.src = src;
        img.alt = attrs["aria-label"] || "";
        img.loading = "lazy";
        el.appendChild(img);
      }
    }

    if (tag === "select") {
      el.disabled = index < 0 || "disabled" in attrs;
      for (const opt of kids) {
        if (!Array.isArray(opt)) continue;
        const o = document.createElement("option");
        o.value = String(opt[1]?.value ?? "");
        o.textContent = (opt[2] || []).map((c) => (typeof c === "string" ? c : "")).join("");
        el.appendChild(o);
      }
      el.value = String(attrs.value ?? "");
      el.addEventListener("change", async () => {
        await flushBufferedEdit();
        if (index >= 0) api.action(index, el.value);
      });
      return el;
    }

    if (tag === "button") {
      el.type = "button";
      el.disabled = index < 0 || "disabled" in attrs;
      if (index >= 0) {
        el.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          await flushBufferedEdit();
          api.action(index, null);
        });
      }
    } else if (index >= 0) {
      el.style.cursor = "pointer";
      el.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        await flushBufferedEdit();
        api.action(index, null);
      });
    }

    for (const child of kids) {
      el.appendChild(renderNode(child, isSvg, focusedKey, focusedEl));
    }
    return el;
  }

  function mountFrame(model) {
    if (!model || !Array.isArray(model.tree)) return;
    currentModel = model;
    splashEl.classList.add("hidden");

    const activeEl = document.activeElement;
    const keepInput = activeEl && (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA") && appEl.contains(activeEl)
      ? activeEl : null;
    const focusedKey = keepInput ? keepInput.dataset.prismInputKey : null;
    const selStart = keepInput ? keepInput.selectionStart : null;
    const selEnd = keepInput ? keepInput.selectionEnd : null;

    // Remember scroll offsets for scrollable panes
    const prevScrolls = new Map();
    appEl.querySelectorAll("[data-register='catalog'], .ticket, [data-register='products']").forEach((node, i) => {
      const k = node.id || node.getAttribute("data-register") || String(i);
      prevScrolls.set(k, node.scrollTop);
    });

    patching = true;
    try {
      const tree = model.tree;
      const isDialog = !!(tree[1] && "data-dialog" in tree[1]);
      if (isDialog) {
        let backdrop = appEl.querySelector(":scope > .prism-dialog-backdrop");
        if (!backdrop) {
          backdrop = document.createElement("div");
          backdrop.className = "prism-dialog-backdrop";
          appEl.appendChild(backdrop);
        }
        const surface = renderNode(tree, false, focusedKey, keepInput);
        surface.classList.add("prism-dialog-surface");
        backdrop.replaceChildren(surface);
      } else {
        const rendered = renderNode(tree, false, focusedKey, keepInput);
        appEl.replaceChildren(rendered);
      }

      // Restore scroll positions
      appEl.querySelectorAll("[data-register='catalog'], .ticket, [data-register='products']").forEach((node, i) => {
        const k = node.id || node.getAttribute("data-register") || String(i);
        if (prevScrolls.has(k)) node.scrollTop = prevScrolls.get(k);
      });

      // Restore input focus & selection cleanly if preserved in the tree
      if (keepInput && appEl.contains(keepInput)) {
        if (document.activeElement !== keepInput) keepInput.focus({ preventScroll: true });
        if (selStart !== null && selEnd !== null && keepInput.setSelectionRange) {
          try { keepInput.setSelectionRange(selStart, selEnd); } catch {}
        }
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
    api.remoteSupportSetMasked(sensitive);
  }
  document.addEventListener("focusin", updatePrivacyMask);
  document.addEventListener("focusout", updatePrivacyMask);

  // Hardware keyboard barcode scanner wedge (rapid keystrokes + Enter when no input focused)
  let scanBuf = "";
  let scanLastAt = 0;
  document.addEventListener("keydown", (ev) => {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !modalEl.classList.contains("hidden")) return;
    if (ev.key === "Escape") {
      api.back();
      return;
    }
    const now = performance.now();
    if (now - scanLastAt > 90) scanBuf = "";
    if (ev.key === "Enter" && scanBuf.length >= 4) {
      const code = scanBuf;
      scanBuf = "";
      ev.preventDefault();
      api.barcode(code);
    } else if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      scanBuf += ev.key;
      scanLastAt = now;
    }
  });

  // ── Host Modals (Merchant Sign-In, Shop Switcher, Staff PIN, TPE, Remote Support) ──
  function closeModal() {
    modalEl.classList.add("hidden");
    modalEl.dataset.sensitive = "0";
    modalEl.replaceChildren();
    updatePrivacyMask();
  }

  function showModal(html, { sensitive = false, onMount } = {}) {
    modalEl.dataset.sensitive = sensitive ? "1" : "0";
    modalEl.innerHTML = `<div class="host-card">${html}</div>`;
    modalEl.classList.remove("hidden");
    updatePrivacyMask();
    onMount?.(modalEl.querySelector(".host-card"));
  }

  async function openMerchantModal() {
    const st = await api.merchantStatus();
    if (st?.active) {
      showModal(`
        <h2>Compte commerçant</h2>
        <p class="sub">Boutique active : <strong>${escapeHtml(st.shopName || st.shopId)}</strong>${st.staffName ? ` · Opérateur : ${escapeHtml(st.staffName)}` : ""}</p>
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
          card.querySelector("#m-sync").onclick = async () => { closeModal(); await api.merchantRefresh(); };
          card.querySelector("#m-logout").onclick = async () => { closeModal(); await api.merchantSignOut(); };
          const sh = card.querySelector("#m-shops");
          if (sh) sh.onclick = () => openShopsModal(st.shops || []);
        },
      });
      return;
    }
    showModal(`
      <h2>Connexion caisse.bzh</h2>
      <p class="sub">Connectez votre boutique en direct (les identifiants sont chiffrés localement par le trousseau système).</p>
      <div class="host-field"><label for="m-email">E-mail</label><input id="m-email" type="email" autocomplete="username" placeholder="boutique@exemple.fr"></div>
      <div class="host-field"><label for="m-pass">Mot de passe</label><input id="m-pass" type="password" autocomplete="current-password"></div>
      <div id="m-err" class="host-error hidden"></div>
      <div class="host-actions">
        <button type="button" class="host-btn host-btn-sec" id="m-cancel">Annuler</button>
        <button type="button" class="host-btn host-btn-pri" id="m-submit">Se connecter</button>
      </div>
    `, {
      sensitive: true,
      onMount(card) {
        const email = card.querySelector("#m-email");
        const pass = card.querySelector("#m-pass");
        const err = card.querySelector("#m-err");
        const btn = card.querySelector("#m-submit");
        email.focus();
        card.querySelector("#m-cancel").onclick = closeModal;
        const submit = async () => {
          btn.disabled = true;
          err.classList.add("hidden");
          const res = await api.merchantLogin(email.value.trim(), pass.value);
          btn.disabled = false;
          if (res?.ok) {
            closeModal();
            showToast("Boutique connectée");
          } else {
            err.textContent = res?.message || res?.error || "Connexion refusée";
            err.classList.remove("hidden");
          }
        };
        btn.onclick = submit;
        pass.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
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
        <button type="button" class="host-btn host-btn-sec" id="t-sim">Simuler 12,50 €</button>
        <button type="button" class="host-btn host-btn-sec" id="t-cancel">Fermer</button>
        <button type="button" class="host-btn host-btn-pri" id="t-save">Enregistrer</button>
      </div>
    `, {
      onMount(card) {
        card.querySelector("#t-cancel").onclick = closeModal;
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
          const res = await api.remoteSupportStart(allow);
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
  const overlayState = {
    cursor: null, // { x, y, visible, laser, name, color, at }
    ripples: [],  // { x, y, color, at }
    annotations: [], // { kind, x1, y1, x2, y2, color, at, ttlMs }
    raf: 0,
  };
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

    // Draw fading ink annotations (default 4.4s)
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
        const r = Math.hypot(x2 - x1, y2 - y1);
        ctx.beginPath();
        ctx.arc(x1, y1, r, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Click ripples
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

    // ManageCollab pointer arrow + colored name pill (or red laser dot)
    const c = overlayState.cursor;
    if (c && c.visible && now - c.at < 12_000) {
      const px = c.x * w;
      const py = c.y * h;
      ctx.save();
      if (c.laser) {
        ctx.fillStyle = "rgba(239, 68, 68, 0.28)";
        ctx.beginPath();
        ctx.arc(px, py, 16, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ef4444";
        ctx.beginPath();
        ctx.arc(px, py, 6, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = c.color || "#0369a1";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px, py + 19);
        ctx.lineTo(px + 5.5, py + 14.5);
        ctx.lineTo(px + 13.5, py + 14.5);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      if (c.name) {
        ctx.font = '600 12px "Instrument Sans", sans-serif';
        const tw = ctx.measureText(c.name).width;
        const bx = px + 14, by = py + 16, bw = tw + 14, bh = 22;
        ctx.fillStyle = c.color || "#0369a1";
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, 999);
        ctx.fill();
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

  function stopWebRtc() {
    try { rtcPc?.close(); } catch {}
    rtcPc = null;
    if (rtcStream) {
      for (const tr of rtcStream.getTracks()) try { tr.stop(); } catch {}
      rtcStream = null;
    }
  }

  async function startWebRtc(iceServers) {
    stopWebRtc();
    try {
      const sourceId = await api.remoteSupportMediaSource();
      if (!sourceId) return;
      rtcStream = await navigator.mediaDevices.getUserMedia({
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
      rtcPc = new RTCPeerConnection({ iceServers: Array.isArray(iceServers) ? iceServers : [] });
      for (const track of rtcStream.getVideoTracks()) rtcPc.addTrack(track, rtcStream);
      rtcPc.onicecandidate = (ev) => {
        if (ev.candidate?.candidate) {
          api.remoteSupportSignal({
            type: "rtc_ice",
            candidate: ev.candidate.candidate,
            sdpMid: ev.candidate.sdpMid || "",
            sdpMLineIndex: ev.candidate.sdpMLineIndex || 0,
          });
        }
      };
      rtcPc.onconnectionstatechange = () => {
        api.remoteSupportSignal({ type: "rtc_state", state: rtcPc?.connectionState || "closed" });
      };
      const offer = await rtcPc.createOffer();
      await rtcPc.setLocalDescription(offer);
      api.remoteSupportSignal({ type: "rtc_offer", sdp: offer.sdp });
    } catch {
      // Fallback JPEG frames remain active automatically on the main process.
      stopWebRtc();
    }
  }

  rsBannerToggle.onclick = () => api.remoteSupportToggleControl(!latestRemoteState.controlGranted);
  rsBannerStop.onclick = () => api.remoteSupportStop();

  api.onRemoteState((st) => {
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
      stopWebRtc();
    }
  });

  api.onRemoteOverlay(async (ev) => {
    if (!ev) return;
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
      if (ev.type === "stop") stopWebRtc();
    } else if (ev.type === "start_webrtc") {
      startWebRtc(ev.iceServers);
    } else if (ev.type === "rtc_answer" && rtcPc && ev.sdp) {
      try { await rtcPc.setRemoteDescription({ type: "answer", sdp: ev.sdp }); } catch {}
    } else if (ev.type === "rtc_ice" && rtcPc && ev.candidate) {
      try { await rtcPc.addIceCandidate({ candidate: ev.candidate, sdpMid: ev.sdpMid, sdpMLineIndex: ev.sdpMLineIndex }); } catch {}
    }
  });

  api.onFrame((frame) => mountFrame(frame));
  api.onToast((msg) => showToast(msg));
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
      api.resize({ width: window.innerWidth, dark: window.matchMedia("(prefers-color-scheme: dark)").matches });
    }, 120);
  });

  // Boot the Pure AOT native worker immediately on load
  (async () => {
    try {
      const res = await api.boot({
        width: window.innerWidth,
        dark: window.matchMedia("(prefers-color-scheme: dark)").matches,
      });
      if (res?.images) embeddedImages = res.images;
      if (res?.frame) mountFrame(res.frame);
    } catch (err) {
      splashEl.innerHTML = `<div class="splash-card"><div class="splash-mark">caisse.bzh</div><p class="sub" style="margin-top:12px;color:#b91c1c;">Erreur démarrage AOT : ${escapeHtml(err?.message || err)}</p></div>`;
    }
  })();
})();

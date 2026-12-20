(() => {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const SVG_TAGS = {
    svg: 1, path: 1, circle: 1, ellipse: 1, rect: 1, line: 1, polyline: 1, polygon: 1, g: 1, defs: 1, clipPath: 1, use: 1
  };
  const HTML_TAGS = {
    main: 1, section: 1, header: 1, footer: 1, nav: 1, aside: 1, article: 1,
    button: 1, span: 1, p: 1, h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1,
    ul: 1, ol: 1, li: 1, label: 1, select: 1, option: 1, div: 1,
    input: 1, textarea: 1, strong: 1, em: 1, small: 1, b: 1, a: 1, img: 1,
    table: 1, thead: 1, tbody: 1, tr: 1, th: 1, td: 1, form: 1, code: 1, pre: 1, hr: 1, br: 1
  };

  function createFrameDecoder() {
    let styleTable = [];
    const blockSlots = [];
    const compactRowsByKey = new Map();

    function reset() {
      styleTable = [];
      blockSlots.length = 0;
      compactRowsByKey.clear();
    }

    function expandNode(node, pathKey) {
      if (!Array.isArray(node)) return node;
      const tag = node[0];
      const attrs = node[1] && typeof node[1] === 'object' ? node[1] : {};
      let kids = Array.isArray(node[2]) ? node[2] : [];
      const act = typeof node[3] === 'number' ? node[3] : -1;
      const rawStyle = node[4];
      const style = typeof rawStyle === 'number' ? styleTable[rawStyle] : rawStyle;
      const mode = node[5];
      const slot = typeof node[6] === 'number' ? node[6] : 0;

      if (mode === 'keep-block-1') {
        const saved = blockSlots[slot];
        if (saved) return [tag, attrs, saved, act, style, 'kept', slot];
      }

      if (mode === 'compact-text-1') {
        const prevRows = compactRowsByKey.get(pathKey) || [];
        const out = [];
        for (let i = 0; i < kids.length; i++) {
          const item = kids[i];
          if (item && typeof item === 'object' && !Array.isArray(item) && typeof item.same === 'number') {
            const from = typeof item.from === 'number' ? item.from : 0;
            for (let j = 0; j < item.same; j++) {
              if (prevRows[from + j]) out.push(prevRows[from + j]);
            }
          } else {
            out.push(item);
          }
        }
        compactRowsByKey.set(pathKey, out);
        return [tag, attrs, out, act, style, 'compact-text-1'];
      }

      const expandedKids = new Array(kids.length);
      for (let i = 0; i < kids.length; i++) {
        expandedKids[i] = expandNode(kids[i], pathKey + '/' + i);
      }
      if (attrs['data-prism-region'] === 'menu') {
        blockSlots[slot] = expandedKids;
      }
      return [tag, attrs, expandedKids, act, style];
    }

    function decode(frame) {
      if (!frame || typeof frame !== 'object') return null;
      if (Array.isArray(frame.__prismStyles) && frame.__prismStyles.length >= 1) {
        const start = Number(frame.__prismStyles[0]) || 0;
        if (start === 0) styleTable = [];
        for (let i = 1; i < frame.__prismStyles.length; i++) {
          styleTable[start + i - 1] = frame.__prismStyles[i];
        }
      } else if (Array.isArray(frame.styles)) {
        styleTable = frame.styles.slice();
      }
      const rawTree = Array.isArray(frame.tree) ? frame.tree : Array.isArray(frame.root) ? frame.root : null;
      if (!rawTree) return null;
      return {
        ...frame,
        tree: expandNode(rawTree, '0')
      };
    }

    return { decode, reset };
  }

  function inputKey(attrs, index) {
    if (attrs && attrs.id) return 'id:' + attrs.id;
    if (attrs && attrs.name) return 'name:' + attrs.name;
    if (attrs && attrs['aria-label']) return 'aria:' + attrs['aria-label'];
    return 'idx:' + index;
  }

  function syncAttrs(el, prevAttrs, nextAttrs, isSvg, tag) {
    const prev = prevAttrs || {};
    const next = nextAttrs || {};
    for (const k in prev) {
      if (!(k in next) && k !== 'value' && !k.startsWith('on')) {
        if (k === 'class' || k === 'className') {
          if (!isSvg) el.className = '';
          else el.removeAttribute('class');
        } else {
          el.removeAttribute(k);
        }
      }
    }
    for (const k in next) {
      const v = next[k];
      if (k === 'value' || k.startsWith('on')) continue;
      if (v == null || v === false) {
        if (k === 'class' || k === 'className') {
          if (!isSvg) el.className = '';
          else el.removeAttribute('class');
        } else {
          el.removeAttribute(k);
        }
        continue;
      }
      if (prev[k] === v) continue;
      if ((k === 'class' || k === 'className') && !isSvg) {
        el.className = String(v);
      } else {
        el.setAttribute(k === 'className' ? 'class' : k, v === true ? '' : String(v));
      }
    }
    if (tag === 'button' && !el.getAttribute('type')) el.type = 'button';
  }

  function createPrismDomRenderer(opts) {
    const root = opts.root;
    const onAction = typeof opts.onAction === 'function' ? opts.onAction : function () {};
    const onInput = typeof opts.onInput === 'function' ? opts.onInput : onAction;
    const decoder = createFrameDecoder();
    const compileStyle =
      globalThis.__prismDomStyle && typeof globalThis.__prismDomStyle.compilePrismInlineCss === 'function'
        ? globalThis.__prismDomStyle.compilePrismInlineCss
        : function () { return ''; };

    let prevTree = null;

    function applyStyle(el, styleObj, tag, attrs) {
      const css = compileStyle(styleObj, tag, attrs);
      if (el._prismCss !== css) {
        el._prismCss = css;
        if (css) el.setAttribute('style', css);
        else el.removeAttribute('style');
      }
    }

    function bindClick(el, idx) {
      el._prismAct = idx;
      if (!el._prismClickBound) {
        el._prismClickBound = true;
        el.addEventListener('click', function (ev) {
          if (typeof el._prismAct === 'number' && el._prismAct >= 0 && !el.disabled) {
            ev.stopPropagation();
            onAction(el._prismAct, null);
          }
        });
      }
    }

    function buildNode(node, parentSvg) {
      if (node == null) return document.createTextNode('');
      if (typeof node === 'string' || typeof node === 'number') return document.createTextNode(String(node));
      if (!Array.isArray(node)) return document.createTextNode('');

      const tag = typeof node[0] === 'string' ? node[0] : 'div';
      const attrs = node[1] && typeof node[1] === 'object' ? node[1] : {};
      const kids = Array.isArray(node[2]) ? node[2] : [];
      const idx = typeof node[3] === 'number' ? node[3] : -1;
      const style = node[4];
      const mode = node[5];
      const isSvg = parentSvg || tag === 'svg';

      if (mode === 'compact-text-1') {
        const wrap = document.createElement('div');
        wrap._prismTag = 'compact-text-1';
        syncAttrs(wrap, null, attrs, false, 'div');
        applyStyle(wrap, style, 'div', attrs);
        for (let i = 0; i < kids.length; i++) {
          const row = kids[i];
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = Array.isArray(row)
            ? (typeof row[1] === 'string' || typeof row[1] === 'number' ? String(row[1]) : String(row[0] ?? ''))
            : String(row ?? '');
          const rIdx = Array.isArray(row) && typeof row[3] === 'number' ? row[3] : -1;
          btn.disabled = rIdx < 0;
          bindClick(btn, rIdx);
          wrap.appendChild(btn);
        }
        return wrap;
      }

      const domTag = isSvg && SVG_TAGS[tag] ? tag : (HTML_TAGS[tag] ? tag : 'div');
      const el = isSvg && SVG_TAGS[tag] ? document.createElementNS(SVG_NS, domTag) : document.createElement(domTag);
      el._prismTag = tag;
      el._prismSvg = isSvg;
      syncAttrs(el, null, attrs, isSvg, tag);
      if (!isSvg) applyStyle(el, style, tag, attrs);

      if (!isSvg && (tag === 'input' || tag === 'textarea')) {
        el.dataset.prismInputKey = inputKey(attrs, idx);
        el._prismAct = idx;
        if (tag === 'input') el.type = attrs.type || 'text';
        el.disabled = idx < 0 || 'disabled' in attrs;
        el.value = String(attrs.value ?? '');
        el.addEventListener('input', function () {
          if (typeof el._prismAct === 'number' && el._prismAct >= 0) onInput(el._prismAct, el.value);
        });
        return el;
      }

      if (!isSvg && tag === 'select') {
        el._prismAct = idx;
        el.disabled = idx < 0 || 'disabled' in attrs;
        el.addEventListener('change', function () {
          if (typeof el._prismAct === 'number' && el._prismAct >= 0) onInput(el._prismAct, el.value);
        });
      } else if (!isSvg && (tag === 'button' || idx >= 0)) {
        if (tag === 'button') el.disabled = idx < 0 || 'disabled' in attrs;
        bindClick(el, idx);
      }

      for (let i = 0; i < kids.length; i++) {
        el.appendChild(buildNode(kids[i], isSvg));
      }
      if (!isSvg && tag === 'select' && attrs.value != null) {
        el.value = String(attrs.value);
      }
      return el;
    }

    function patchNode(dom, prev, next, parentSvg) {
      if (prev === next) return dom;
      if (typeof next === 'string' || typeof next === 'number') {
        const text = String(next);
        if (dom && dom.nodeType === 3) {
          if (dom.nodeValue !== text) dom.nodeValue = text;
          return dom;
        }
        return document.createTextNode(text);
      }
      if (!Array.isArray(next)) return buildNode(next, parentSvg);

      const tag = typeof next[0] === 'string' ? next[0] : 'div';
      const attrs = next[1] && typeof next[1] === 'object' ? next[1] : {};
      const kids = Array.isArray(next[2]) ? next[2] : [];
      const idx = typeof next[3] === 'number' ? next[3] : -1;
      const style = next[4];
      const mode = next[5];
      const isSvg = parentSvg || tag === 'svg';
      const expectedTag = mode === 'compact-text-1' ? 'compact-text-1' : tag;

      const reusable =
        dom &&
        dom.nodeType === 1 &&
        dom._prismTag === expectedTag &&
        Boolean(dom._prismSvg) === Boolean(isSvg) &&
        ((tag !== 'input' && tag !== 'textarea') || dom.dataset.prismInputKey === inputKey(attrs, idx));

      if (!reusable) return buildNode(next, parentSvg);

      const prevAttrs = Array.isArray(prev) && prev[1] && typeof prev[1] === 'object' ? prev[1] : null;
      const prevKids = Array.isArray(prev) && Array.isArray(prev[2]) ? prev[2] : [];

      if (mode === 'compact-text-1') {
        syncAttrs(dom, prevAttrs, attrs, false, 'div');
        applyStyle(dom, style, 'div', attrs);
        while (dom.childNodes.length > kids.length) dom.removeChild(dom.lastChild);
        for (let i = 0; i < kids.length; i++) {
          const row = kids[i];
          let btn = dom.childNodes[i];
          if (!btn) {
            btn = document.createElement('button');
            btn.type = 'button';
            dom.appendChild(btn);
          }
          const label = Array.isArray(row)
            ? (typeof row[1] === 'string' || typeof row[1] === 'number' ? String(row[1]) : String(row[0] ?? ''))
            : String(row ?? '');
          if (btn.textContent !== label) btn.textContent = label;
          const rIdx = Array.isArray(row) && typeof row[3] === 'number' ? row[3] : -1;
          btn.disabled = rIdx < 0;
          bindClick(btn, rIdx);
        }
        return dom;
      }

      syncAttrs(dom, prevAttrs, attrs, isSvg, tag);
      if (!isSvg) applyStyle(dom, style, tag, attrs);

      if (!isSvg && (tag === 'input' || tag === 'textarea')) {
        dom._prismAct = idx;
        if (tag === 'input' && dom.type !== (attrs.type || 'text')) dom.type = attrs.type || 'text';
        dom.disabled = idx < 0 || 'disabled' in attrs;
        const desired = String(attrs.value ?? '');
        if (document.activeElement !== dom && dom.value !== desired) dom.value = desired;
        return dom;
      }

      if (!isSvg && tag === 'select') {
        dom._prismAct = idx;
        dom.disabled = idx < 0 || 'disabled' in attrs;
      } else if (!isSvg && (tag === 'button' || idx >= 0 || dom._prismClickBound)) {
        if (tag === 'button') dom.disabled = idx < 0 || 'disabled' in attrs;
        if (idx >= 0 || tag === 'button') bindClick(dom, idx);
        else dom._prismAct = -1;
      }

      // Preserve a focused input even if sibling indices shifted
      const active = document.activeElement;
      const activeKey = active && active.parentNode === dom && active.dataset ? active.dataset.prismInputKey : '';
      if (activeKey) {
        let targetIdx = -1;
        for (let i = 0; i < kids.length; i++) {
          const k = kids[i];
          if (Array.isArray(k) && (k[0] === 'input' || k[0] === 'textarea') && inputKey(k[1], k[3]) === activeKey) {
            targetIdx = i;
            break;
          }
        }
        if (targetIdx >= 0) {
          patchNode(active, null, kids[targetIdx], isSvg);
          while (dom.firstChild && dom.firstChild !== active) dom.removeChild(dom.firstChild);
          while (dom.lastChild && dom.lastChild !== active) dom.removeChild(dom.lastChild);
          for (let i = 0; i < targetIdx; i++) dom.insertBefore(buildNode(kids[i], isSvg), active);
          for (let i = targetIdx + 1; i < kids.length; i++) dom.appendChild(buildNode(kids[i], isSvg));
          return dom;
        }
      }

      const max = Math.max(dom.childNodes.length, kids.length);
      for (let i = 0; i < max; i++) {
        const cur = dom.childNodes[i];
        if (i >= kids.length) {
          while (dom.childNodes.length > kids.length) dom.removeChild(dom.lastChild);
          break;
        }
        if (!cur) {
          dom.appendChild(buildNode(kids[i], isSvg));
        } else {
          const patched = patchNode(cur, prevKids[i], kids[i], isSvg);
          if (patched !== cur) dom.replaceChild(patched, cur);
        }
      }
      if (!isSvg && tag === 'select' && attrs.value != null) {
        dom.value = String(attrs.value);
      }
      return dom;
    }

    function render(rawFrame) {
      const decoded = decoder.decode(rawFrame);
      if (!decoded || !decoded.tree) return null;
      const cur = root.firstChild;
      if (!cur || !prevTree) {
        root.replaceChildren(buildNode(decoded.tree, false));
      } else {
        const patched = patchNode(cur, prevTree, decoded.tree, false);
        if (patched !== cur) root.replaceChild(patched, cur);
      }
      prevTree = decoded.tree;
      return decoded;
    }

    function reset() {
      decoder.reset();
      prevTree = null;
      root.replaceChildren();
    }

    return { render, reset };
  }

  globalThis.__prismDomRenderer = { createFrameDecoder, createPrismDomRenderer };
})();

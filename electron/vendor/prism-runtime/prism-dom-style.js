(() => {
  const NON_TOUCH = { checkbox: 1, radio: 1, hidden: 1, range: 1, color: 1 };
  const LEAF_TAGS = {
    span: 1, div: 1, p: 1, a: 1, b: 1, strong: 1, em: 1, small: 1,
    label: 1, li: 1, h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1, header: 1, footer: 1
  };
  const cache = new WeakMap();

  function argbToCssColor(val) {
    return String(val).replace(/#([0-9a-fA-F]{2})([0-9a-fA-F]{6})\b/g, function (_m, a, rgb) {
      return '#' + rgb + a;
    });
  }

  function compilePrismInlineCss(styleObj, tag, attrs) {
    const normTag = typeof tag === 'string' ? tag.toLowerCase() : '';
    const inputType = normTag === 'input' && attrs && typeof attrs.type === 'string' ? attrs.type.toLowerCase() : '';
    const isTouchControl = normTag === 'button' || normTag === 'select' || (normTag === 'input' && !NON_TOUCH[inputType]);

    if (!styleObj || typeof styleObj !== 'object') {
      if (normTag === 'button') return 'display:inline-flex;align-items:center;justify-content:center;min-height:44px;';
      if (isTouchControl) return 'min-height:44px;';
      return '';
    }

    const cacheKey = normTag + ':' + inputType;
    let byTag = cache.get(styleObj);
    if (byTag) {
      const hit = byTag.get(cacheKey);
      if (hit !== undefined) return hit;
    }

    let css = '';
    let hasBorder = false, hasBorderTop = false, hasBorderBottom = false, hasBorderLeft = false, hasBorderRight = false;
    let hasBorderStyle = false, hasBorderTopStyle = false, hasBorderBottomStyle = false, hasBorderLeftStyle = false, hasBorderRightStyle = false;
    let elevation = 0, shadowColor = '';
    const display = typeof styleObj.display === 'string' ? styleObj.display.trim() : '';
    const isGrid = display === 'grid';
    const isHidden = display === 'none';
    let hasWeights = false, hasGapOrFlexProps = false, hasFlexDirection = false;
    let hasHeight = false, hasMinHeight = false, hasAlignItems = false, hasJustifyContent = false;
    let hasFlex = false, hasMinWidth = false, hasMarginBottom = false, isBorderless = false, textAlignCenter = false;

    for (const [k, rawV] of Object.entries(styleObj)) {
      if (typeof rawV !== 'string' || !rawV.length) continue;
      if (k === 'columns' || k === 'weights' || k === 'gradient' || k === 'elevation' || k === 'shadow' || k === 'active-opacity' || k === 'max-lines' || k === 'ellipsize') {
        if (k === 'weights' && isGrid) {
          const tracks = rawV.trim().split(/\s+/).map(function (n) { return 'minmax(0, ' + n + 'fr)'; }).join(' ');
          css += 'grid-template-columns:' + tracks + ';';
          hasWeights = true;
        } else if (k === 'gradient' && rawV !== 'none') {
          const fixed = argbToCssColor(rawV);
          css += fixed.includes('gradient(') ? 'background-image:' + fixed + ';' : 'background-image:linear-gradient(' + fixed + ');';
        } else if (k === 'elevation') {
          elevation = Math.max(0, Number(rawV) || 0);
        } else if (k === 'shadow') {
          shadowColor = argbToCssColor(rawV);
        }
        continue;
      }
      const v = argbToCssColor(rawV);
      if (k === 'border-width') {
        if (v === '0' || v === '0px') isBorderless = true;
        else hasBorder = true;
      } else if (k === 'border-top-width' && v !== '0' && v !== '0px') hasBorderTop = true;
      else if (k === 'border-bottom-width' && v !== '0' && v !== '0px') hasBorderBottom = true;
      else if (k === 'border-left-width' && v !== '0' && v !== '0px') hasBorderLeft = true;
      else if (k === 'border-right-width' && v !== '0' && v !== '0px') hasBorderRight = true;
      else if (k === 'border-style') hasBorderStyle = true;
      else if (k === 'border-top-style') hasBorderTopStyle = true;
      else if (k === 'border-bottom-style') hasBorderBottomStyle = true;
      else if (k === 'border-left-style') hasBorderLeftStyle = true;
      else if (k === 'border-right-style') hasBorderRightStyle = true;
      else if (k === 'row-gap' || k === 'column-gap') hasGapOrFlexProps = true;
      else if (k === 'flex-direction') { hasGapOrFlexProps = true; hasFlexDirection = true; }
      else if (k === 'align-items') { hasGapOrFlexProps = true; hasAlignItems = true; }
      else if (k === 'justify-content') { hasGapOrFlexProps = true; hasJustifyContent = true; }
      else if (k === 'height' && v !== 'auto') hasHeight = true;
      else if (k === 'min-height' && v !== 'auto') hasMinHeight = true;
      else if (k === 'flex') hasFlex = true;
      else if (k === 'min-width') hasMinWidth = true;
      else if (k === 'margin-bottom') hasMarginBottom = true;
      else if (k === 'text-align' && v === 'center') textAlignCenter = true;
      css += k + ':' + v + ';';
    }

    if (isGrid && !hasWeights && styleObj.columns) {
      const cols = Math.max(1, parseInt(styleObj.columns, 10) || 1);
      css += 'grid-template-columns:repeat(' + cols + ', minmax(0, 1fr));';
    }
    if (hasBorder && !hasBorderStyle) css += 'border-style:solid;';
    if (hasBorderTop && !hasBorderTopStyle && !hasBorderStyle) css += 'border-top-style:solid;';
    if (hasBorderBottom && !hasBorderBottomStyle && !hasBorderStyle) css += 'border-bottom-style:solid;';
    if (hasBorderLeft && !hasBorderLeftStyle && !hasBorderStyle) css += 'border-left-style:solid;';
    if (hasBorderRight && !hasBorderRightStyle && !hasBorderStyle) css += 'border-right-style:solid;';
    if (elevation > 0) {
      const sc = shadowColor || 'rgba(16, 40, 34, 0.10)';
      css += 'box-shadow:0 ' + Math.round(elevation) + 'px ' + Math.round(elevation * 3.5) + 'px ' + sc + ';';
    }

    if (!isHidden) {
      if (!display && hasHeight && textAlignCenter && LEAF_TAGS[normTag]) {
        css += 'display:inline-flex;';
        if (!hasAlignItems) css += 'align-items:center;';
        if (!hasJustifyContent) css += 'justify-content:center;';
      } else if (!display && normTag === 'button') {
        css += 'display:inline-flex;';
        if (!hasAlignItems) css += 'align-items:center;';
        if (!hasJustifyContent) css += 'justify-content:center;';
      } else if (!display && hasGapOrFlexProps) {
        css += 'display:flex;';
        if (!hasFlexDirection) css += 'flex-direction:column;';
      } else if (!display && normTag === 'label' && hasMarginBottom) {
        css += 'display:block;';
      }
      if (isTouchControl && !hasHeight && !hasMinHeight) css += 'min-height:44px;';
      if (hasFlex && !hasMinWidth) css += 'min-width:0;';
      if ((normTag === 'input' || normTag === 'textarea') && isBorderless) css += 'outline:none;border-radius:inherit;';
    }

    if (!byTag) { byTag = new Map(); cache.set(styleObj, byTag); }
    byTag.set(cacheKey, css);
    return css;
  }

  globalThis.__prismDomStyle = { argbToCssColor, compilePrismInlineCss };
})();

const safeUrlCache = new Map();

export function safeUrl(value) {
  if (typeof value !== 'string' || !value) return null;
  if (safeUrlCache.has(value)) return safeUrlCache.get(value);
  let href = null;
  try {
    const url = new URL(value, document.baseURI);
    if (url.protocol === 'https:' || url.protocol === 'http:') href = url.href;
  } catch (_) { }
  if (safeUrlCache.size >= 4096) safeUrlCache.clear();
  safeUrlCache.set(value, href);
  return href;
}

export function el(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const key in props) {
      const value = props[key];
      if (value === null || value === undefined || value === false) continue;
      if (key === 'text') node.textContent = String(value);
      else if (key === 'class') node.className = value;
      else if (key === 'dataset') {
        for (const k in value) node.dataset[k] = value[k];
      } else if (key === 'style') {
        const style = node.style;
        for (const k in value) style.setProperty(k, value[k]);
      } else if (key.charCodeAt(0) === 111 && key.charCodeAt(1) === 110 && typeof value === 'function') {
        node.addEventListener(key.slice(2), value);
      } else if (key === 'src' || key === 'href') {
        const href = safeUrl(value);
        if (href) node.setAttribute(key, href);
      } else {
        node.setAttribute(key, value === true ? '' : String(value));
      }
    }
  }
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'object') node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function icon(paths, { size = 16, viewBox = '0 0 24 24' } = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

export function clear(node) {
  node.textContent = '';
}

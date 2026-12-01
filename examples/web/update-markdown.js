import { renderMarkdown } from './markdown.js';

// Preserve existing nodes (and code/table scroll positions) while tokens arrive.
export function syncChildren(target, source) {
  for (let index = 0; index < source.childNodes.length; index++) {
    const next = source.childNodes[index];
    const current = target.childNodes[index];
    if (!current) {
      target.append(next.cloneNode(true));
    } else if (current.nodeType !== next.nodeType || current.nodeName !== next.nodeName) {
      current.replaceWith(next.cloneNode(true));
    } else if (next.nodeType === 3) {
      if (current.nodeValue !== next.nodeValue) current.nodeValue = next.nodeValue;
    } else if (next.nodeType === 1) {
      for (const attribute of [...current.attributes]) {
        if (!next.hasAttribute(attribute.name)) current.removeAttribute(attribute.name);
      }
      for (const attribute of next.attributes) {
        if (current.getAttribute(attribute.name) !== attribute.value) current.setAttribute(attribute.name, attribute.value);
      }
      syncChildren(current, next);
    }
  }
  while (target.childNodes.length > source.childNodes.length) target.lastChild.remove();
}

export function updateMarkdown(target, text, options) {
  const template = target.ownerDocument.createElement('template');
  template.innerHTML = renderMarkdown(text, options);
  syncChildren(target, template.content);
}

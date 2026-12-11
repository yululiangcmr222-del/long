import zh from './locales/zh-CN.js';

// Capture only original template text, before user data or conversation history is rendered.
export function bindTemplateLocale(root) {
  const keys = new Map(Object.entries(zh).map(([key, value]) => [value, key]));
  const bindings = [];
  for (const el of root.querySelectorAll('*')) {
    for (const attr of ['aria-label', 'placeholder', 'title', 'alt']) {
      const value = el.getAttribute(attr);
      if (keys.has(value)) bindings.push({ read: () => el.getAttribute(attr), write: v => el.setAttribute(attr,v), key: keys.get(value), value });
    }
    for (const text of el.childNodes) {
      if (text.nodeType !== 3) continue;
      const value = text.nodeValue;
      if (keys.has(value.trim())) bindings.push({ read: () => text.nodeValue, write: v => { text.nodeValue = v; }, key: keys.get(value.trim()), value, suffix: value.match(/\s*$/)[0] });
    }
  }
  return t => { for (const b of bindings) {
    if (b.read() !== b.value) continue; // Dynamic labels belong to their renderer.
    b.value = t(b.key) + (b.suffix || ''); b.write(b.value);
  } };
}

// Explicit template keys; never scan conversation text or user input.
export function bindTemplateLocale(root) {
  const bindings = [];
  for (const el of root.querySelectorAll('[data-i18n], [data-i18n-title], [data-i18n-label], [data-i18n-placeholder], [data-i18n-alt]')) {
    for (const [marker, attr] of [['title','title'], ['label','aria-label'], ['placeholder','placeholder'], ['alt','alt']]) {
      const key = el.getAttribute(`data-i18n-${marker}`);
      if (key) bindings.push({ read: () => el.getAttribute(attr), write: v => el.setAttribute(attr,v), key, value: el.getAttribute(attr) });
    }
    const key = el.getAttribute('data-i18n');
    const text = [...el.childNodes].find(n => n.nodeType === 3 && n.textContent.trim());
    if (key && text) bindings.push({ read: () => text.nodeValue, write: v => { text.nodeValue = v; }, key, value: text.nodeValue });
  }
  return t => { for (const b of bindings) {
    if (b.read() !== b.value) continue;
    b.value = t(b.key); b.write(b.value);
  } };
}

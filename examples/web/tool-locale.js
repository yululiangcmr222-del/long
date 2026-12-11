import { t } from './i18n.js';
const lastText = new WeakMap();
const attributes = new WeakMap();
export function bindTranslatedAttribute(element, attribute, key, options = {}, translate = t) {
  const bindings = attributes.get(element) || new Map();
  const value = translate(key, options);
  bindings.set(attribute, { key, options, value });
  attributes.set(element, bindings);
  element.dataset.localeAttributes = '';
  element.setAttribute(attribute, value);
}
export function traceLabel(translate, steps, tools, failed, duration) {
  return [steps ? translate('tools.steps', { count: steps }) : '', tools ? translate('tools.calls', { count: tools }) : '', failed ? translate('tools.failures', { count: failed }) : '', duration ? translate('tools.duration', { duration }) : ''].filter(Boolean).join(' · ');
}
export function bindTranslatedText(element, key, options = {}, translate = t) {
  element.dataset.localeKey = key;
  element.dataset.localeOptions = JSON.stringify(options);
  element.textContent = render(key, options, translate);
  lastText.set(element, element.textContent);
}
function render(key, options, translate) {
  if (key === 'tools.trace') return traceLabel(translate, options.steps, options.tools, options.failed, options.duration);
  return translate(key, options);
}
export function refreshTranslatedText(root, translate = t) {
  for (const element of root.querySelectorAll('[data-locale-attributes]')) {
    for (const [attribute, binding] of attributes.get(element) || []) {
      if (element.getAttribute(attribute) !== binding.value) continue;
      binding.value = translate(binding.key, binding.options);
      element.setAttribute(attribute, binding.value);
    }
  }
  for (const element of root.querySelectorAll('[data-locale-key]')) {
    if (lastText.get(element) !== element.textContent) continue;
    element.textContent = render(element.dataset.localeKey, JSON.parse(element.dataset.localeOptions || '{}'), translate);
    lastText.set(element, element.textContent);
  }
}

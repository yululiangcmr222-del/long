import { t } from '@long/shared/i18n';
const lastText = new WeakMap();
const attributes = new WeakMap();
const renderedText = new WeakMap();
const renderedAttributes = new WeakMap();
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
/** Bind text produced by a render closure (composite labels, live error details). */
export function bindRenderedText(element, renderText) {
  element.dataset.localeRender = '';
  element.textContent = renderText();
  renderedText.set(element, { renderText, value: element.textContent });
}
/** Bind an attribute produced by a render closure. */
export function bindRenderedAttribute(element, attribute, renderValue) {
  const bindings = renderedAttributes.get(element) || new Map();
  const value = renderValue();
  bindings.set(attribute, { renderValue, value });
  renderedAttributes.set(element, bindings);
  element.dataset.localeRenderAttributes = '';
  element.setAttribute(attribute, value);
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
  for (const element of root.querySelectorAll('[data-locale-render-attributes]')) {
    for (const [attribute, binding] of renderedAttributes.get(element) || []) {
      if (element.getAttribute(attribute) !== binding.value) continue;
      binding.value = binding.renderValue();
      element.setAttribute(attribute, binding.value);
    }
  }
  for (const element of root.querySelectorAll('[data-locale-key]')) {
    if (lastText.get(element) !== element.textContent) continue;
    element.textContent = render(element.dataset.localeKey, JSON.parse(element.dataset.localeOptions || '{}'), translate);
    lastText.set(element, element.textContent);
  }
  for (const element of root.querySelectorAll('[data-locale-render]')) {
    const binding = renderedText.get(element);
    if (!binding || binding.value !== element.textContent) continue;
    binding.value = binding.renderText();
    element.textContent = binding.value;
  }
}

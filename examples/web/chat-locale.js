const labels = [
  ['#new-session span', 'textContent', 'nav.new'],
  ['.history-label > span', 'textContent', 'nav.workspaces'],
  ['#model-settings-open span', 'textContent', 'nav.settings'],
  ['#session-search', 'placeholder', 'nav.search'],
  ['#session-search', 'ariaLabel', 'nav.search'],
  ['#home-workspace-search', 'placeholder', 'nav.filter'],
  ['#empty .welcome-copy p', 'textContent', 'chat.welcome'],
  ['#jump-bottom', 'textContent', 'chat.latest'],
  ['#input', 'placeholder', 'chat.input'], ['#input', 'title', 'chat.keys'], ['#input', 'ariaLabel', 'chat.message'],
  ['#stop', 'title', 'chat.stop'], ['#stop', 'ariaLabel', 'chat.stop'],
];

export function updateSendLabel(button, t, busy) {
  button.textContent = t(busy ? 'chat.steer' : 'chat.send');
  button.title = t(busy ? 'chat.steerHint' : 'chat.sendHint');
  button.setAttribute('aria-label', button.title);
}

export function applyChatLocale(doc, api, busy) {
  doc.documentElement.lang = api.getLocale();
  for (const [selector, property, key] of labels) {
    const node = doc.querySelector(selector);
    if (node) node[property] = api.t(key);
  }
  updateSendLabel(doc.querySelector('#send'), api.t, busy);
}

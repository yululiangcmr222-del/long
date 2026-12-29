export * from './i18n.js';
export * from './history-pages.js';
export * from './error-locale.js';
export * from './shell-card.js';
export * from './compact-request.js';
export * from './session-overview.js';

/** @param {string} text */
export function isSkillCommand(text) {
  return /^\/skill(?::|\s|$)/.test(text);
}

/** @param {string} text */
export function parseSkillCommand(text) {
  const match = /^\/skill(?::|[ \t]+)([a-z0-9][a-z0-9-]{0,63})(?:\s|$)/.exec(text);
  return match?.[1] ? { name: match[1], task: text.slice(match[0].length) } : undefined;
}

/** @param {string} text */
export function promptTitleText(text) {
  return parseSkillCommand(text.trim())?.task.trim() || text;
}

import template from './shared/settings.html?raw';
import { bindModelSettings } from './shared/model-settings.js';
import { bindSkillSettings } from './shared/skill-settings.js';
import { bindTemplateLocale } from './shared/static-locale.js';
import { refreshTranslatedText } from './shared/tool-locale.js';
import { onLocaleChange, t } from '@long/shared/i18n';
import { api } from './api';

export function mountSettings(workspaceId:()=>string | undefined, isBusy:()=>boolean, onSaved:()=>void) {
  const source = document.createElement('template');
  source.innerHTML = template;
  const dialog = source.content.querySelector('#model-settings-dialog')!;
  document.body.append(dialog);
  const translate = bindTemplateLocale(dialog);
  translate(t);
  const off = onLocaleChange(() => {translate(t); refreshTranslatedText(dialog);});
  bindSkillSettings({api,workspaceId});
  bindModelSettings({api,isBusy,onSaved});
  return () => {off(); dialog.remove();};
}

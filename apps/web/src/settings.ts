import template from '../../../examples/web/index.html?raw';
import { bindModelSettings } from '../../../examples/web/model-settings.js';
import { bindSkillSettings } from '../../../examples/web/skill-settings.js';
import { bindTemplateLocale } from '../../../examples/web/static-locale.js';
import { refreshTranslatedText } from '../../../examples/web/tool-locale.js';
import { onLocaleChange, t } from '../../../examples/web/i18n.js';
import { api } from './api';

// Reuse the same settings form and validation as the classic UI, without booting app.js.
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

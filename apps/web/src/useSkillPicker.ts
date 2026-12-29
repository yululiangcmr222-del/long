import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { t } from '@long/shared/i18n';
import { api } from './api';

interface Catalog { restrictedMode: boolean; skills: { name: string; description: string }[] }
export type PickerItem = { kind: 'skill' | 'compact' | 'retry'; name: string; description: string };

export function useSkillPicker(workspaceId: string | undefined, draft: string, edit: (value: string) => void, input: RefObject<HTMLTextAreaElement | null>) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'button' | 'inline'>();
  const [catalog, setCatalog] = useState<Catalog>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [search, setSearch] = useState('');
  const [index, setIndex] = useState(0);
  const open = !!workspaceId && !!mode;
  const close = () => setMode(undefined);
  useEffect(() => { setMode(undefined); }, [workspaceId]);
  useEffect(() => {
    if (!open || !workspaceId) return;
    const controller = new AbortController();
    api<Catalog>('/api/skills?scope=available&workspaceId=' + encodeURIComponent(workspaceId), { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(result.skills) || typeof result.restrictedMode !== 'boolean') setFailed(true);
        else setCatalog(result);
      }, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [open, workspaceId, retry]);

  const query = search.toLowerCase().trim();
  const items: PickerItem[] = [];
  if (mode === 'inline' && '/compact'.startsWith(draft)) {
    items.push({ kind: 'compact', name: 'compact', description: t('activity.compact') });
  }
  if (open && catalog) {
    const rank = (name: string) => name === query ? 0 : name.startsWith(query) ? 1 : name.includes(query) ? 2 : 3;
    const matches = catalog.skills.filter(skill => skill.name.includes(query) || skill.description.toLowerCase().includes(query));
    matches.sort((a, b) => rank(a.name) - rank(b.name));
    for (const skill of matches) items.push({ ...skill, kind: 'skill' });
  }
  if (failed) items.push({ kind: 'retry', name: t('reader.retry'), description: t('reader.failed') });
  const status = failed ? undefined : !catalog ? 'reader.loading' : catalog.restrictedMode ? 'server.skillRestricted'
    : !catalog.skills.length ? 'chat.noSkills' : !items.length ? 'chat.noSkillMatch' : undefined;
  const current = items[index];
  useEffect(() => { menu.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' }); }, [index, search, catalog]);
  function show(next: 'button' | 'inline', value = '') {
    if (!open) { setCatalog(undefined); setFailed(false); }
    setSearch(value); setIndex(0); setMode(next);
  }
  function choose(item: PickerItem) {
    if (item.kind === 'retry') { setFailed(false); setIndex(0); setRetry(n => n + 1); return; }
    if (item.kind === 'compact') edit('/compact ');
    else edit(`/skill:${item.name} ${mode === 'inline' ? '' : draft}`);
    close();
    input.current?.focus();
  }
  function handleKeyDown(e: KeyboardEvent) {
    if (!open || e.nativeEvent.isComposing || e.keyCode === 229) return false;
    if (e.key === 'Escape') { close(); input.current?.focus(); }
    else if (items.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      setIndex((index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
    } else if (e.key === 'Enter' && !e.shiftKey) {
      // Enter belongs to the open menu, even while loading or with no matches.
      if (current) choose(current);
    } else return false;
    e.preventDefault(); return true;
  }
  return {
    id, menu, mode, items, index, search, status, open, close, setIndex, choose, handleKeyDown,
    controls: { 'aria-controls': open ? id : undefined, 'aria-activedescendant': open && current ? `${id}-${index}` : undefined },
    toggle: () => open ? close() : show('button'),
    filter: (value: string) => show('button', value),
    onChange(value: string) {
      // Only a whole command token can open the menu; never replace the task text.
      const match = /^\/skill(?:(?::|[ \t]+)([a-z0-9-]*))?$/.exec(value);
      if (value === '/compact') close();
      else if (match) show('inline', match[1]);
      else if (/^\/[a-z0-9-]*$/.test(value)) show('inline', value.slice(1));
      else close();
    },
  };
}

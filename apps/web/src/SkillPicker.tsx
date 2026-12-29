import { BookOpen, Minimize2, X } from 'lucide-react';
import { t } from '@long/shared/i18n';
import { ComposerCommandItem, ComposerMenu, ComposerMenuItem } from './components/assistant-ui/elements/composer';
import type { useSkillPicker } from './useSkillPicker';

type Picker = ReturnType<typeof useSkillPicker>;

export function SkillLabel({ name, remove }: { name: string; remove?: () => void }) {
  const label = <><BookOpen size={14} aria-hidden="true" /><span className="truncate">{name}</span></>;
  const style = 'inline-flex max-w-full items-center gap-1 rounded-lg bg-primary/10 px-2 py-1 text-xs font-medium text-foreground';
  return remove ? <button type="button" className={style} onClick={remove} aria-label={t('chat.removeSkill', { name })}>
    {label}<X size={13} aria-hidden="true" />
  </button> : <span className={style}>{label}</span>;
}

export function SkillButton({ picker, selected }: { picker: Picker; selected: boolean }) {
  return <button type="button" className="icon-button grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted aria-pressed:bg-muted aria-pressed:text-primary"
    title={t('chat.pickSkill')} aria-label={t('chat.pickSkill')} aria-expanded={picker.open} aria-controls={picker.open ? picker.id : undefined} aria-pressed={selected}
    onMouseDown={e => e.preventDefault()} onClick={picker.toggle}><BookOpen size={17} aria-hidden="true" /></button>;
}

export function SkillMenu({ picker: p }: { picker: Picker }) {
  if (!p.open) return null;
  return <ComposerMenu ref={p.menu} onMouseDown={e => { if (!(e.target instanceof HTMLInputElement)) e.preventDefault(); }}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) p.close(); }}>
    {p.mode === 'button' && <input autoFocus role="combobox" aria-expanded aria-autocomplete="list" {...p.controls}
      className="rounded-lg bg-transparent px-3 py-2 text-sm outline-none" aria-label={t('chat.searchSkills')}
      placeholder={t('chat.searchSkills')} value={p.search} onChange={e => p.filter(e.target.value)} onKeyDown={p.handleKeyDown} />}
    {p.status && <div role="status" className="p-2 text-sm text-muted-foreground">{t(p.status)}</div>}
    <div role="listbox" id={p.id} aria-label={t('chat.pickSkill')} className="max-h-[min(35dvh,300px)] overflow-auto overscroll-contain">
      {p.items.map((item, i) => {
        const props = { id: `${p.id}-${i}`, role: 'option', 'aria-selected': i === p.index, active: i === p.index,
          tabIndex: -1, onMouseMove: () => p.setIndex(i), onClick: () => p.choose(item) };
        return item.kind === 'retry' ? <ComposerMenuItem key="retry" {...props}>{item.description} {item.name}</ComposerMenuItem>
          : <ComposerCommandItem key={`${item.kind}:${item.name}`} {...props} title={item.description}
              command={{ name: item.kind === 'skill' ? `skill:${item.name}` : item.name, description: item.description, icon: item.kind === 'skill' ? BookOpen : Minimize2 }} />;
      })}
    </div>
  </ComposerMenu>;
}

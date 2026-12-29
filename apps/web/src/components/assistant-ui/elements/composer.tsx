// Adapted from assistant-ui's standalone composer elements (MIT, see ../LICENSE).
// https://github.com/assistant-ui/assistant-ui/blob/main/packages/ui/src/components/react/assistant-ui/elements/composer.tsx
import type { ComponentProps } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { field, floating } from './surfaces';

export interface ComposerCommand {
  name: string;
  description: string;
  icon: LucideIcon;
}

// Long anchors the menu to the full composer rather than a toolbar item.
export function ComposerMenu({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="composer-menu" data-open className={cn(floating,
    'absolute inset-x-0 bottom-full z-[120] mb-2 flex flex-col gap-0.5 rounded-2xl p-1.5 shadow-lg', className)} {...props} />;
}

export function ComposerMenuItem({ active = false, className, ...props }: ComponentProps<'button'> & { active?: boolean }) {
  return <button type="button" data-slot="composer-menu-item" data-active={active || undefined}
    className={cn('flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-[13.5px] transition-colors',
      active ? field : 'hover:bg-foreground/[0.04]', className)} {...props} />;
}

export function ComposerCommandItem({ command, active, ...props }: Omit<ComponentProps<'button'>, 'children'> & {
  command: ComposerCommand; active: boolean;
}) {
  return <ComposerMenuItem active={active} {...props}>
    <command.icon className="size-3.5 shrink-0 text-muted-foreground" />
    <span className="max-w-[55%] truncate font-medium">{`/${command.name}`}</span>
    <span className="flex-1 truncate text-start text-xs text-muted-foreground">{command.description}</span>
    <span className="flex w-4 justify-end">{active && <kbd className="rounded bg-foreground/[0.06] px-1 font-mono text-[10px] text-muted-foreground">↵</kbd>}</span>
  </ComposerMenuItem>;
}

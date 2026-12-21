import * as React from 'react';
import { Select as SelectPrimitive } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '../../lib/utils';

export type SelectOption = { value: string; label: React.ReactNode };

export function Select({
  id,
  value,
  onValueChange,
  options,
  disabled,
  className,
  ariaLabel,
}: {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  options: SelectOption[];
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
}) {
  const selected = options.find((option) => option.value === value);
  const triggerRef = React.useRef<React.ComponentRef<typeof SelectPrimitive.Trigger>>(null);
  const [portalContainer, setPortalContainer] = React.useState<HTMLElement | null>(null);

  // A native modal <dialog> lives in the top layer. A portal appended to
  // document.body sits behind that layer, so the popup is visible to the DOM
  // yet cannot be seen or clicked. Mount it inside the owning dialog instead.
  React.useLayoutEffect(() => {
    const dialog = triggerRef.current?.closest('dialog');
    setPortalContainer(dialog instanceof HTMLElement ? dialog : null);
  }, []);

  return (
    <SelectPrimitive.Root value={value} onValueChange={(next) => onValueChange(String(next ?? ''))} disabled={disabled}>
      <SelectPrimitive.Trigger
        ref={triggerRef}
        id={id}
        aria-label={ariaLabel}
        data-slot="select-trigger"
        className={cn(
          'flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-border bg-background px-2.5 text-[14px] text-foreground outline-none transition-colors focus-visible:border-ring disabled:cursor-not-allowed disabled:opacity-50 data-[popup-open]:border-ring',
          className,
        )}
      >
        <SelectPrimitive.Value className="truncate text-left">{selected?.label ?? value}</SelectPrimitive.Value>
        <SelectPrimitive.Icon className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
          <ChevronDown className="size-3.5" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal container={portalContainer ?? undefined}>
        <SelectPrimitive.Positioner sideOffset={4} alignItemWithTrigger={false} className="z-50 outline-none">
          <SelectPrimitive.Popup data-slot="select-content" className="min-w-[var(--anchor-width)] overflow-hidden rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md outline-none">
            <SelectPrimitive.List>
              {options.map((option) => (
                <SelectPrimitive.Item
                  key={option.value}
                  value={option.value}
                  data-slot="select-item"
                  data-value={option.value}
                  className="flex cursor-default select-none items-center justify-between gap-2 rounded-md px-2 py-1.5 text-[14px] outline-none data-[highlighted]:bg-muted"
                >
                  <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                  <SelectPrimitive.ItemIndicator>
                    <Check className="size-3.5" />
                  </SelectPrimitive.ItemIndicator>
                </SelectPrimitive.Item>
              ))}
            </SelectPrimitive.List>
          </SelectPrimitive.Popup>
        </SelectPrimitive.Positioner>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

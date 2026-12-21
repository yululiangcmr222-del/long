import type { ComponentProps, ReactNode } from 'react';
import { ChevronRightIcon } from 'lucide-react';
import {
  CollapsibleContent,
  CollapsibleRoot,
  CollapsibleTrigger,
} from '@/components/assistant-ui/elements/collapsible-root';
import { cn } from '@/lib/utils';

export type TraceStatus = 'running' | 'error';

type TraceSlots = {
  root: string;
  trigger: string;
  content: string;
};

const TRACE_SLOTS: TraceSlots = {
  root: 'trace-collapsible',
  trigger: 'trace-collapsible-trigger',
  content: 'trace-collapsible-content',
};

/**
 * A compact activity line in the style of the Agentbase example: icon, title,
 * optional inline preview and trailing note, with an optional disclosure.
 * Keeping it independent of the generic ToolFallback lets Long describe
 * coding actions in its own words without drawing a card for every group.
 */
export function TraceRow({
  icon,
  title,
  about,
  note,
  status,
  open,
  onOpenChange,
  children,
  className,
  rootProps,
  toolCount,
  slots = TRACE_SLOTS,
}: {
  icon: ReactNode;
  title: ReactNode;
  about?: ReactNode;
  note?: ReactNode;
  status?: TraceStatus;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
  className?: string;
  toolCount?: number;
  rootProps?: Omit<
    ComponentProps<typeof CollapsibleRoot>,
    'open' | 'onOpenChange' | 'children' | 'className'
  >;
  slots?: TraceSlots;
}) {
  return (
    <CollapsibleRoot
      data-slot={slots.root}
      data-tool-count={toolCount}
      open={open}
      onOpenChange={onOpenChange}
      className={cn('flex w-full min-w-0 flex-col', className)}
      {...rootProps}
    >
      <CollapsibleTrigger
        data-slot={slots.trigger}
        className="group/trace-collapsible-trigger flex w-fit max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-lg text-start text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <span
          data-slot="trace-line"
          data-status={status}
          className="flex w-fit max-w-full min-w-0 items-center gap-2 text-[13.5px] leading-5 text-muted-foreground transition-colors"
        >
          <span
            data-slot="trace-icon"
            aria-hidden="true"
            className="flex size-4 shrink-0 items-center justify-center opacity-65 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4"
          >
            {icon}
          </span>
          <span
            data-slot="trace-title"
            className={cn(
              'min-w-0 truncate font-medium motion-reduce:shimmer-none',
              status === 'error' ? 'text-destructive' : 'text-foreground/80',
              status === 'running' && 'shimmer',
            )}
          >
            {title}
            {about ? <span className="ms-1.5 font-normal text-muted-foreground">{about}</span> : null}
          </span>
          {note ? (
            <span
              data-slot="trace-description"
              className="shrink-0 text-xs text-muted-foreground tabular-nums"
            >
              {note}
            </span>
          ) : null}
        </span>
        <span
          data-slot="trace-icon"
          aria-hidden="true"
          className="flex size-4 shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4"
        >
          <ChevronRightIcon
            strokeWidth={2}
            className="size-4 transition-transform group-aria-expanded/trace-collapsible-trigger:rotate-90 group-data-panel-open/trace-collapsible-trigger:rotate-90 motion-reduce:transition-none rtl:-scale-x-100"
          />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent
        data-slot={slots.content}
        className="h-(--collapsible-panel-height) min-w-0 overflow-hidden transition-[height] duration-200 data-ending-style:h-0 data-starting-style:h-0"
      >
        <div
          data-slot="trace-collapsible-content-inner"
          className="ms-[7px] mt-2 mb-1 min-w-0 border-s ps-4 pe-1 leading-relaxed wrap-break-word text-muted-foreground"
        >
          {open ? children : null}
        </div>
      </CollapsibleContent>
    </CollapsibleRoot>
  );
}

"use client";

import type { ComponentProps } from "react";
import { ArrowUpIcon, XIcon } from "lucide-react";
import { t } from "@long/shared/i18n";
import { cn } from "@/lib/utils";
import { field, ghostButton, mono, paper } from "./surfaces";

export interface QueuedMessage {
  id: string;
  text: string;
  /** Locally submitted instruction not yet acknowledged by the server. */
  pending?: boolean;
  /** Withdrawal requested; awaiting server confirmation. */
  removing?: boolean;
}

/**
 * Official assistant-ui MessageQueue element, copied locally with Long's
 * pending/removing flags and translated copy. Presentation only: Long keeps
 * its own queue transport and withdrawal logic.
 */
export function MessageQueue({
  running,
  queued,
  onCancel,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  "children" | "running" | "queued" | "onCancel"
> & {
  running: string;
  queued: readonly QueuedMessage[];
  onCancel?: (id: string) => void;
}) {
  return (
    <div
      data-slot="message-queue"
      className={cn("flex w-full max-w-sm flex-col gap-2", className)}
      {...props}
    >
      <div className={cn(paper, "flex items-center gap-2.5 rounded-2xl p-3")}>
        <span className="relative flex size-2 shrink-0">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-blue-500/60 motion-reduce:hidden" />
          <span className="relative inline-flex size-2 rounded-full bg-blue-500 dark:bg-blue-400" />
        </span>
        <span className="text-foreground/90 min-w-0 flex-1 truncate text-[13.5px]">
          {running}
        </span>
        <span className={cn(mono, "text-muted-foreground shrink-0")}>
          {t("chat.running")}
        </span>
      </div>

      {queued.length > 0 && (
        <div className="flex items-baseline justify-between gap-2 px-1">
          <span
            role="status"
            aria-live="polite"
            className={cn(mono, "text-muted-foreground shrink-0")}
          >
            {t("feedback.queuedCount", { count: queued.length })}
          </span>
          <span className={cn(mono, "text-muted-foreground truncate")}>
            {t("chat.steerPickupHint")}
          </span>
        </div>
      )}

      <ul className="flex flex-col gap-1.5">
        {queued.map((message, index) => (
          <li
            key={message.id}
            className={cn(
              field,
              "steering-item fade-in slide-in-from-bottom-1 animate-in fill-mode-both flex items-center gap-2.5 rounded-2xl py-2 pr-2 pl-3 duration-300 motion-reduce:animate-none",
              message.removing && "opacity-60",
            )}
          >
            <span
              className={cn(
                mono,
                "text-muted-foreground w-3 shrink-0 tabular-nums",
              )}
            >
              {index + 1}
            </span>
            <span
              title={message.text}
              className={cn(
                "text-foreground/60 min-w-0 flex-1 truncate text-[13.5px]",
                message.pending && "text-foreground/40",
              )}
            >
              {message.text}
            </span>
            {message.pending && (
              <span className={cn(mono, "text-muted-foreground shrink-0")}>
                {t("chat.steerSending")}
              </span>
            )}
            <ArrowUpIcon className="text-foreground/25 size-3 shrink-0" />
            {onCancel && (
              <button
                type="button"
                data-withdraw
                aria-label={t("reader.withdraw")}
                disabled={message.pending || message.removing}
                onClick={() => onCancel(message.id)}
                className={cn(
                  ghostButton,
                  "size-6 shrink-0 disabled:pointer-events-none disabled:opacity-40",
                )}
              >
                <XIcon className="size-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

"use client";

import { ErrorPrimitive, MessagePrimitive } from "@assistant-ui/react";
import { CircleAlertIcon } from "lucide-react";
import { t } from "@long/shared/i18n";

/**
 * assistant-ui Error state element, adapted to Long's message runtime.
 * https://github.com/assistant-ui/assistant-ui/blob/main/packages/ui/src/components/react/assistant-ui/elements/error-state.tsx
 * Keep the official banner layout; Long has no message reload adapter, so no
 * retry action is offered. Error detail remains the original runtime text.
 */
export function MessageError() {
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root
        data-slot="error-state"
        className="run-error fade-in animate-in flex w-full max-w-sm items-start gap-2.5 rounded-2xl bg-red-500/[0.06] px-4 py-3 text-sm duration-300 motion-reduce:animate-none dark:bg-red-500/10"
      >
        <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-red-500/80" />
        <div className="min-w-0 flex-1">
          <p className="m-0 font-medium text-red-600 dark:text-red-400">
            {t("feedback.generationStopped")}
          </p>
          <ErrorPrimitive.Message className="mt-0.5 block max-h-64 overflow-auto whitespace-pre-wrap text-[13px] leading-snug text-red-600/60 [overflow-wrap:anywhere] dark:text-red-400/60" />
        </div>
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  );
}

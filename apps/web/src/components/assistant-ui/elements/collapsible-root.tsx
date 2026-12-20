"use client";

import { Collapsible } from "@base-ui/react/collapsible";
import { forwardRef } from "react";

export const CollapsibleRoot = forwardRef<
  React.ComponentRef<typeof Collapsible.Root>,
  React.ComponentPropsWithoutRef<typeof Collapsible.Root>
>(function CollapsibleRoot(props, ref) {
  return <Collapsible.Root ref={ref} data-slot="collapsible" {...props} />;
});

export function CollapsibleTrigger({ ...props }: Collapsible.Trigger.Props) {
  return <Collapsible.Trigger data-slot="collapsible-trigger" {...props} />;
}

export function CollapsibleContent({ keepMounted = true, ...props }: Collapsible.Panel.Props) {
  // Keep panels mounted so scroll anchoring and in-page search see stable rows.
  return <Collapsible.Panel data-slot="collapsible-content" keepMounted={keepMounted} {...props} />;
}

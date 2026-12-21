import * as React from "react"
import { Menu as MenuPrimitive } from "@base-ui/react/menu"
import { buttonVariants } from "./button"
import { cn } from "../../lib/utils"

function DropdownMenu({ ...props }: MenuPrimitive.Root.Props) {
  return <MenuPrimitive.Root data-slot="dropdown-menu" {...props} />
}

function DropdownMenuTrigger({
  className,
  ...props
}: MenuPrimitive.Trigger.Props) {
  return (
    <MenuPrimitive.Trigger
      data-slot="dropdown-menu-trigger"
      className={className}
      {...props}
    />
  )
}

type DropdownMenuContentProps = MenuPrimitive.Popup.Props &
  Pick<
    MenuPrimitive.Positioner.Props,
    | "align"
    | "alignOffset"
    | "anchor"
    | "collisionPadding"
    | "side"
    | "sideOffset"
  >

function DropdownMenuContent({
  className,
  align = "end",
  alignOffset = 0,
  anchor,
  collisionPadding = 8,
  side = "bottom",
  sideOffset = 4,
  ...props
}: DropdownMenuContentProps) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        collisionPadding={collisionPadding}
        positionMethod="fixed"
        side={side}
        sideOffset={sideOffset}
        className="isolate z-50"
      >
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-content"
          className={cn(
            "z-50 grid min-w-[136px] max-w-[min(360px,calc(100vw-16px))] gap-0 rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none [overflow-wrap:anywhere]",
            className
          )}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  )
}

function DropdownMenuItem({
  className,
  variant = "ghost",
  ...props
}: MenuPrimitive.Item.Props & {
  variant?: "ghost" | "destructive"
}) {
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      className={cn(
        buttonVariants({ variant, size: "sm" }),
        "w-full cursor-default justify-start text-left data-disabled:pointer-events-none data-disabled:opacity-50",
        variant === "destructive" &&
          "data-highlighted:bg-destructive/20 data-highlighted:text-destructive",
        variant === "ghost" &&
          "data-highlighted:bg-muted data-highlighted:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
}

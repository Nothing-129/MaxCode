import type { ComponentProps, ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { SidebarNavigationIcon } from "./sidebar-navigation-icon"

/** Compact action button shared by the fixed sidebar navigation. */
export function SidebarNavButton({
  icon,
  label,
  active,
  trailing,
  variant = "filled",
  className,
  ...props
}: ComponentProps<"button"> & {
  icon: "compose" | "clock" | "tasks"
  label: string
  active?: boolean
  trailing?: ReactNode
  variant?: "filled" | "ghost"
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      type="button"
      {...props}
      title={label}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group relative flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg bg-sidebar-accent/35 px-0.5",
        "text-[0.875rem] leading-5 text-sidebar-foreground outline-none",
        "transition-colors duration-150 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        variant === "ghost" &&
          "justify-start gap-2 border-0 bg-transparent px-2.5",
        active && "bg-sidebar-primary/10",
        icon !== "clock" &&
          "text-[0.8125rem] font-medium leading-5 tracking-normal text-[#404040] dark:text-sidebar-foreground",
        icon !== "clock" && "font-semibold",
        className
      )}
    >
      <SidebarNavigationIcon
        name={icon}
        className={cn(
          "size-3.5 shrink-0 text-sidebar-foreground/75",
          icon !== "clock" && "size-4 text-current [stroke-width:1.75]"
        )}
      />
      <span className="truncate">{label}</span>
      {trailing}
    </Button>
  )
}

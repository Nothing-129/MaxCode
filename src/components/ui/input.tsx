import * as React from "react"

import { cn } from "@/lib/utils"
import { controlSize, type ControlSize } from "@/components/ui/control-size"

function Input({
  className,
  type,
  controlSize: size = "default",
  ...props
}: React.ComponentProps<"input"> & { controlSize?: ControlSize }) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "bg-input/30 border-input aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 rounded-4xl border px-3 py-0 text-base transition-colors file:h-full file:text-sm file:font-medium focus-visible:ring-0 aria-invalid:ring-1 md:text-sm file:text-foreground placeholder:text-muted-foreground w-full min-w-0 outline-none file:inline-flex file:border-0 file:bg-transparent disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 read-only:bg-muted/40 read-only:text-muted-foreground read-only:cursor-default",
        controlSize[size].height,
        className
      )}
      {...props}
    />
  )
}

export { Input }

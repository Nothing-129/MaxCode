import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { SELECTOR_MENU_SURFACE } from "@/components/chat/selector-menu-style"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { source } from "./contract-source"

describe("concentric menu and segmented control edges", () => {
  it("subtracts the inset and real border once, even with a square theme", () => {
    const css = source("src/app/globals.css").replace(/\s+/g, "")
    expect(css).toContain(
      "--frame-inner:max(0px,calc(var(--frame-radius)-var(--frame-inset)-var(--frame-border)))"
    )
    expect(css).toContain("--frame-inset:--spacing(1);--frame-border:0px")
    expect(css).toContain(
      ".ui-selector-frame{--frame-inset:--spacing(1.5);--frame-border:1px"
    )
  })

  it.each([false, true])(
    "keeps portal rows aligned (bordered %s)",
    (bordered) => {
      render(
        <DropdownMenu open modal={false}>
          <DropdownMenuTrigger>Choose</DropdownMenuTrigger>
          <DropdownMenuContent
            className={bordered ? SELECTOR_MENU_SURFACE : undefined}
          >
            <DropdownMenuItem>Reset</DropdownMenuItem>
            <DropdownMenuRadioGroup value="auto">
              <DropdownMenuRadioItem value="auto">Auto</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )
      const menu = screen.getByRole("menu")
      expect(menu).toHaveClass("rounded-(--frame-radius)", "p-(--frame-inset)")
      expect(menu.classList.contains("ui-selector-frame")).toBe(bordered)
      expect(menu.classList.contains("border")).toBe(bordered)
      for (const role of ["menuitem", "menuitemradio"]) {
        expect(screen.getByRole(role)).toHaveClass(
          "rounded-(--frame-inner)",
          "gap-2"
        )
      }
    }
  )

  it.each(["horizontal", "vertical"] as const)(
    "uses the actual %s tab direction",
    (orientation) => {
      render(
        <Tabs orientation={orientation} defaultValue="one">
          <TabsList>
            <TabsTrigger value="one">One</TabsTrigger>
          </TabsList>
        </Tabs>
      )
      const list = screen.getByRole("tablist")
      expect(list).toHaveAttribute("aria-orientation", orientation)
      expect(list).toHaveClass(
        "ui-tabs-frame",
        "p-(--frame-inset)",
        "rounded-(--frame-radius)"
      )
      expect(screen.getByRole("tab")).toHaveClass("rounded-(--frame-inner)")
    }
  )

  it("insets grouped and ungrouped select options at the same viewport", () => {
    const select = source("src/components/ui/select.tsx")
    expect(select).toMatch(
      /<SelectPrimitive\.Viewport\b[^>]*p-\(--frame-inset\)/
    )
    expect(select).not.toMatch(/<SelectPrimitive\.Group\b[^>]*\bp-/)
    expect(select).toMatch(
      /<SelectPrimitive\.Item\b[^>]*rounded-\(--frame-inner\)/
    )
  })
})

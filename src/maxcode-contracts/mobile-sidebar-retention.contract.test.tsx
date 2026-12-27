import { useEffect, useState } from "react"
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { SidebarProvider, useSidebarContext } from "@/contexts/sidebar-context"
import { useCollapseSidebarOnNavigate } from "@/hooks/use-collapse-sidebar-on-navigate"
import { source } from "./contract-source"

afterEach(cleanup)

describe("mobile sidebar retention", () => {
  it("prepares swipe styles before the first tap only for retained drawers", () => {
    const registerProperty = vi.fn()
    vi.stubGlobal("CSS", { ...globalThis.CSS, registerProperty })
    try {
      function ClosedDrawer({ retain }: { retain: boolean }) {
        return (
          <Drawer open={false} swipeDirection="left">
            <DrawerContent keepMounted={retain} inert>
              <DrawerTitle>Sidebar</DrawerTitle>
            </DrawerContent>
          </Drawer>
        )
      }
      const { rerender } = render(<ClosedDrawer retain={false} />)
      expect(registerProperty).not.toHaveBeenCalled()
      rerender(<ClosedDrawer retain />)
      expect(
        registerProperty.mock.calls.map(([property]) => property.name)
      ).toEqual([
        "--drawer-swipe-movement-x",
        "--drawer-swipe-movement-y",
        "--drawer-snap-point-offset",
        "--drawer-swipe-progress",
        "--drawer-swipe-strength",
      ])
      expect(registerProperty.mock.calls.every(([p]) => !p.inherits)).toBe(true)
      rerender(<ClosedDrawer retain />)
      expect(registerProperty).toHaveBeenCalledTimes(5)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("keeps action-only conversation views out of sidebar renders", () => {
    const rendered = vi.fn()
    function Conversation() {
      const collapse = useCollapseSidebarOnNavigate()
      rendered()
      return <button onClick={collapse}>Navigate</button>
    }
    function Toggle() {
      const { isOpen, toggle } = useSidebarContext()
      return (
        <button aria-expanded={isOpen} onClick={toggle}>
          Sidebar
        </button>
      )
    }
    vi.stubGlobal("innerWidth", 390)
    try {
      render(
        <SidebarProvider>
          <Conversation />
          <Toggle />
        </SidebarProvider>
      )
      const button = screen.getByText("Sidebar")
      const count = rendered.mock.calls.length
      expect(button).toHaveAttribute("aria-expanded", "false")
      fireEvent.click(button)
      expect(button).toHaveAttribute("aria-expanded", "true")
      fireEvent.click(button)
      expect(button).toHaveAttribute("aria-expanded", "false")
      expect(rendered).toHaveBeenCalledTimes(count)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("applies repeated mobile open and dismiss requests without reversing them", () => {
    vi.stubGlobal("innerWidth", 390)
    try {
      const { result } = renderHook(() => useSidebarContext(), {
        wrapper: SidebarProvider,
      })
      expect(result.current.isOpen).toBe(false)
      act(() => {
        result.current.setOpen(true)
        result.current.setOpen(true)
      })
      expect(result.current.isOpen).toBe(true)
      act(() => {
        result.current.setOpen(false)
        result.current.close()
      })
      expect(result.current.isOpen).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("prepares closed content once and retains local state across reopening", async () => {
    const mounted = vi.fn()
    const unmounted = vi.fn()
    function Content() {
      useEffect(() => {
        mounted()
        return unmounted
      }, [])
      return <input aria-label="Sidebar filter" defaultValue="" />
    }
    function Shell() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button onClick={() => setOpen(!open)}>Toggle sidebar</button>
          <Drawer open={open} onOpenChange={setOpen} swipeDirection="left">
            <DrawerContent
              keepMounted
              inert={!open}
              className="mobile-sidebar-drawer"
              showCloseButton={false}
            >
              <DrawerTitle>Sidebar</DrawerTitle>
              <Content />
            </DrawerContent>
          </Drawer>
        </>
      )
    }
    render(<Shell />)
    await waitFor(() => expect(mounted).toHaveBeenCalledOnce())
    const popup = document.querySelector(".mobile-sidebar-drawer")
    expect(popup).toHaveAttribute("inert")
    expect(popup).not.toHaveClass(
      "data-starting-style:transform-(--closed-transform)"
    )
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.queryByRole("textbox")).toBeNull()
    fireEvent.click(screen.getByText("Toggle sidebar"))
    const filter = await screen.findByRole("textbox")
    expect(popup).not.toHaveAttribute("inert")
    fireEvent.change(filter, { target: { value: "Keep my filter" } })
    fireEvent.click(screen.getByText("Toggle sidebar"))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(popup).toHaveAttribute("inert")
    expect(unmounted).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText("Toggle sidebar"))
    expect(await screen.findByRole("textbox")).toBe(filter)
    expect(filter).toHaveValue("Keep my filter")
    expect(mounted).toHaveBeenCalledOnce()
  })

  it("retains both the mobile drawer and sidebar list while keeping restoration gating", () => {
    const layout = source("src/app/workspace/layout.tsx")
    const mobile = layout.slice(
      layout.indexOf("function MobileFolderWorkspaceShell("),
      layout.indexOf("function FolderWorkspaceShell(")
    )
    expect(mobile).toContain("open={sidebarRestored && sidebarOpen}")
    expect(mobile).toMatch(
      /onOpenChange=\{setSidebarOpen\}[^>]*>[\s\S]*?<FolderTitleBar \/>\s*<DrawerContent/
    )
    expect(mobile).toContain("inert={!sidebarRestored || !sidebarOpen}")
    expect(mobile).toMatch(/<DrawerContent\s+keepMounted/)
    expect(mobile).toContain("<Sidebar keepVisible />")
  })

  it("keeps both boxes measurable off screen and starts sliding on the opening frame", () => {
    // Base UI sets hidden on both the viewport and its popup. Restoring
    // only one still leaves the virtualizer with a zero-height scrollport.
    const css = source("src/app/globals.css")
    expect(css).toMatch(
      /\[data-slot="drawer-viewport"\]\[hidden\]:has\(> \.mobile-sidebar-drawer\)\s*\{[^}]*display: block/
    )
    expect(css).toMatch(
      /\.mobile-sidebar-drawer\[hidden\]\s*\{[^}]*display: flex/
    )
    expect(css).toMatch(
      /\.mobile-sidebar-drawer\[hidden\]\s*\{[^}]*visibility: hidden[^}]*transform: var\(--closed-transform\)/
    )
    expect(css).not.toContain(
      ".mobile-sidebar-drawer[data-open][data-starting-style]"
    )
    expect(css).toMatch(
      /\.mobile-sidebar-drawer:not\(\[data-nested-drawer-open\]\)\s*\{[^}]*--drawer-frontmost-height: initial/
    )
  })
})

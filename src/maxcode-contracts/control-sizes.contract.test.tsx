import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { Search } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Select, SelectTrigger } from "@/components/ui/select"
import { source } from "./contract-source"

describe("shared single-line control sizes", () => {
  it.each([
    ["xs", "icon-xs", "xs", 6, 3],
    ["sm", "icon-sm", "sm", 7, 3.5],
    ["default", "icon", "md", 8, 4],
    ["lg", "icon-lg", "lg", 10, 4.5],
  ] as const)(
    "aligns %s fields, actions and icons",
    (size, iconSize, token, height, icon) => {
      render(
        <>
          <Button size={size}>Save</Button>
          <Button size={iconSize} aria-label="Search">
            <Search />
          </Button>
          <Input controlSize={size} size={12} />
          <InputGroup controlSize={size} />
          <Select>
            <SelectTrigger size={size}>Model</SelectTrigger>
          </Select>
        </>
      )
      expect(source("src/app/globals.css")).toContain(
        `--control-${token}: --spacing(${height})`
      )
      const textButton = screen.getByRole("button", { name: "Save" })
      const iconButton = screen.getByRole("button", { name: "Search" })
      const input = screen.getByRole("textbox")
      expect(input).toHaveAttribute("size", "12")
      const group = screen.getByRole("group")
      const select = screen.getByRole("combobox")
      for (const element of [textButton, input, group, select]) {
        expect(element).toHaveClass(`h-(--control-${token})`)
      }
      expect(iconButton).toHaveClass(`size-(--control-${token})`)
      for (const element of [textButton, iconButton, group, select]) {
        expect(element).toHaveClass(`[--control-icon:--spacing(${icon})]`)
      }
    }
  )

  it("keeps embedded actions independent of the surrounding field", () => {
    render(
      <InputGroup>
        <InputGroupInput />
        <InputGroupButton size="icon-xs" aria-label="Find">
          <Search />
        </InputGroupButton>
      </InputGroup>
    )
    expect(screen.getByRole("group")).toHaveClass("h-(--control-md)")
    expect(screen.getByRole("button")).toHaveClass(
      "size-(--control-xs)",
      "[--control-icon:--spacing(3)]"
    )
  })

  it("preserves larger touch targets and explicit sizing", () => {
    render(
      <>
        <Button size="icon-sm" className="size-11" aria-label="Back">
          <Search className="size-5" />
        </Button>
        <Input className="h-auto" />
      </>
    )
    expect(screen.getByRole("button")).toHaveClass("size-11")
    expect(screen.getByRole("button")).not.toHaveClass("size-(--control-sm)")
    expect(screen.getByRole("textbox")).not.toHaveClass("h-(--control-md)")
    const css = source("src/app/globals.css")
    expect(css).toMatch(
      /@media \(width < 48rem\), \(pointer: coarse\)\s*\{[^}]*--control-sm: --spacing\(8\);\s*--control-md: --spacing\(9\);/
    )
  })
})

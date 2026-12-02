import { describe, expect, it } from "vitest"
import { source } from "./contract-source"

describe("narrow settings panels", () => {
  it("wraps both the OfficeCLI installation path and the actions", () => {
    const office = source("src/components/settings/office-tools-settings.tsx")
    expect(office).toMatch(
      /<code className="[^"]*wrap-anywhere">\s*{info.path}/
    )
    expect(office).toContain("min-w-0 flex-[1_1_14rem]")
    expect(office).toContain("flex max-w-full flex-wrap items-center gap-2")
  })

  it("keeps all account actions on a separate wrapping line in a narrow row", () => {
    const accounts = source(
      "src/components/settings/version-control-settings.tsx"
    )
    expect(accounts).toContain("@container/account")
    expect(accounts).toMatch(/basis-full flex-wrap[^"]*@xl\/account:basis-auto/)
    expect(accounts).toContain('aria-label={t("removeAccount")}')
  })
})

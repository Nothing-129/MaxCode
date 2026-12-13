import { render, screen, cleanup } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { SettingsShell } from "@/components/settings/settings-shell"
import { source } from "./contract-source"

const runtime = vi.hoisted(() => ({ environment: "electron" }))
vi.mock("@/lib/transport/detect", () => ({
  detectEnvironment: () => runtime.environment,
}))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("next/navigation", () => ({
  usePathname: () => "/settings/general",
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }))
vi.mock("@/components/layout/app-title-bar", () => ({
  AppTitleBar: () => null,
}))
// The navigation shell also renders About, which starts the desktop updater.
vi.mock("@/components/settings/settings-about", () => ({
  SettingsAbout: () => null,
}))
vi.mock("@/components/ui/app-toaster", () => ({ AppToaster: () => null }))
afterEach(cleanup)

describe("desktop Web service for phone access", () => {
  it.each(["electron"])("keeps the Web service entry in %s", (environment) => {
    runtime.environment = environment
    render(
      <SettingsShell>
        <div>Settings</div>
      </SettingsShell>
    )
    expect(
      screen.getByRole("button", { name: "nav.web_service" })
    ).toBeVisible()
  })

  it("does not offer desktop listener controls in the phone browser", () => {
    runtime.environment = "web"
    render(
      <SettingsShell>
        <div>Settings</div>
      </SettingsShell>
    )
    expect(screen.queryByRole("button", { name: "nav.web_service" })).toBeNull()
  })

  it("keeps the private transport separate and restores saved public listener settings", () => {
    const server = source("src-tauri/src/bin/maxcode_server.rs")
    expect(server).toContain("let shutdown_signal = if electron.is_some()")
    expect(server).toContain(
      "Arc::new(maxcode_lib::web::shutdown::ShutdownSignal::new())"
    )
    expect(server).toContain("if config.auto_start || hosted_team")
    expect(server).toContain("maxcode_lib::todo::hosted_team_service_required(")
    expect(server).toContain("config.public_share_url.as_deref()")
    expect(server).toContain(
      "maxcode_lib::web::do_start_web_server_with_state("
    )
    expect(server).toContain(
      "maxcode_lib::web::do_stop_web_server(&state.web_server_state).await"
    )
    const handlers = source("src-tauri/src/web/handlers/web_server.rs")
    expect(handlers).toContain("if crate::update::runtime::is_electron()")
    expect(handlers).toContain("crate::web::do_start_web_server_with_state(")
  })
})

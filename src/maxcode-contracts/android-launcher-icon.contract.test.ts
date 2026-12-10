import { describe, expect, it } from "vitest"
import { source } from "./contract-source"

const resources = "android-webview/app/src/main/res"

describe("Android launcher icon", () => {
  it("uses the same adaptive foreground for regular and round masks", () => {
    const manifest = source("android-webview/app/src/main/AndroidManifest.xml")
    expect(manifest).toContain('android:icon="@mipmap/ic_launcher"')
    expect(manifest).toContain('android:roundIcon="@mipmap/ic_launcher_round"')

    for (const icon of ["ic_launcher", "ic_launcher_round"]) {
      const definition = source(`${resources}/mipmap-anydpi/${icon}.xml`)
      expect(definition).toContain("<adaptive-icon")
      expect(definition).toContain(
        '<foreground android:drawable="@drawable/ic_launcher_foreground"'
      )
    }
  })

  it("keeps the artwork prominent at different launcher icon sizes", () => {
    const foreground = source(
      `${resources}/drawable/ic_launcher_foreground.xml`
    )
    expect(foreground).toContain('android:drawable="@drawable/maxcode_icon"')
    for (const edge of ["Left", "Top", "Right", "Bottom"]) {
      expect(foreground).toContain(`android:inset${edge}="24%"`)
    }
  })
})

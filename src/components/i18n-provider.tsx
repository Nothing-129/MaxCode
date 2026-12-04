"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { NextIntlClientProvider, type AbstractIntlMessages } from "next-intl"
import { getFallbackMessages, getMessagesForLocale } from "@/i18n/messages"
import {
  DEFAULT_LANGUAGE_SETTINGS,
  getSystemLocaleCandidates,
  LANGUAGE_COOKIE_KEY,
  LANGUAGE_MODE_COOKIE_KEY,
  LANGUAGE_SETTINGS_STORAGE_KEY,
  normalizeLanguageSettings,
  resolveAppLocale,
  toIntlLocale,
} from "@/lib/i18n"
import { getSystemLanguageSettings } from "@/lib/api"
import { AppBootLoading } from "@/components/layout/app-boot-loading"
import type { AppLocale, SystemLanguageSettings } from "@/lib/types"

interface AppI18nContextValue {
  appLocale: AppLocale
  languageSettings: SystemLanguageSettings
  languageSettingsLoaded: boolean
  setLanguageSettings: (settings: SystemLanguageSettings) => void
}

const AppI18nContext = createContext<AppI18nContextValue | null>(null)

function persistLanguageSettings(settings: SystemLanguageSettings) {
  if (typeof window === "undefined") return

  try {
    window.localStorage.setItem(
      LANGUAGE_SETTINGS_STORAGE_KEY,
      JSON.stringify(settings)
    )
  } catch {
    // Ignore write failures (e.g. disabled storage).
  }
}

function persistLanguageCookies(
  settings: SystemLanguageSettings,
  appLocale: AppLocale
) {
  if (typeof document === "undefined") return

  const maxAge = 60 * 60 * 24 * 365
  document.cookie = `${LANGUAGE_MODE_COOKIE_KEY}=${settings.mode}; Path=/; Max-Age=${maxAge}; SameSite=Lax`
  document.cookie = `${LANGUAGE_COOKIE_KEY}=${toIntlLocale(appLocale)}; Path=/; Max-Age=${maxAge}; SameSite=Lax`
}

export function useAppI18n() {
  const context = useContext(AppI18nContext)
  if (!context) {
    throw new Error("useAppI18n must be used within AppI18nProvider")
  }
  return context
}

function readCachedLanguageSettings(): SystemLanguageSettings {
  if (typeof window === "undefined") return DEFAULT_LANGUAGE_SETTINGS
  try {
    const value = localStorage.getItem(LANGUAGE_SETTINGS_STORAGE_KEY)
    if (value) return normalizeLanguageSettings(JSON.parse(value))
  } catch {
    // Storage can be unavailable in embedded browsers.
  }
  return DEFAULT_LANGUAGE_SETTINGS
}

export function AppI18nProvider({ children }: { children: React.ReactNode }) {
  const [languageSettings, setLanguageSettingsState] =
    useState<SystemLanguageSettings>(readCachedLanguageSettings)
  const [languageSettingsLoaded, setLanguageSettingsLoaded] = useState(false)
  const [catalog, setCatalog] = useState<{
    locale: AppLocale
    messages: AbstractIntlMessages
  } | null>(null)
  const preferenceRevision = useRef(0)

  const [systemLocaleCandidates, setSystemLocaleCandidates] = useState(
    getSystemLocaleCandidates
  )

  const setLanguageSettings = useCallback(
    (settings: SystemLanguageSettings) => {
      preferenceRevision.current++
      const normalized = normalizeLanguageSettings(settings)
      setLanguageSettingsState(normalized)
      persistLanguageSettings(normalized)
    },
    []
  )

  useEffect(() => {
    if (typeof window === "undefined") return

    const onStorage = (event: StorageEvent) => {
      if (event.key !== LANGUAGE_SETTINGS_STORAGE_KEY || !event.newValue) return

      try {
        const next = normalizeLanguageSettings(
          JSON.parse(event.newValue) as SystemLanguageSettings
        )
        preferenceRevision.current++
        setLanguageSettingsState(next)
      } catch {
        // Ignore malformed storage payloads.
      }
    }

    const onLanguageChange = () =>
      setSystemLocaleCandidates(getSystemLocaleCandidates())
    window.addEventListener("languagechange", onLanguageChange)
    window.addEventListener("storage", onStorage)

    return () => {
      window.removeEventListener("languagechange", onLanguageChange)
      window.removeEventListener("storage", onStorage)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const revision = preferenceRevision.current

    getSystemLanguageSettings()
      .then((settings) => {
        if (!cancelled && revision === preferenceRevision.current) {
          setLanguageSettings(settings)
        }
      })
      .catch((err) => {
        console.error("[i18n] load language settings failed:", err)
      })
      .finally(() => {
        if (!cancelled) {
          setLanguageSettingsLoaded(true)
        }
      })

    return () => {
      cancelled = true
    }
  }, [setLanguageSettings])

  const appLocale = resolveAppLocale(languageSettings, systemLocaleCandidates)
  useEffect(() => {
    persistLanguageCookies(languageSettings, appLocale)
  }, [appLocale, languageSettings])

  useEffect(() => {
    let cancelled = false
    getMessagesForLocale(appLocale)
      .then((messages) => {
        if (!cancelled) setCatalog({ locale: appLocale, messages })
      })
      .catch((err) => {
        if (cancelled) return
        console.error("[i18n] load locale messages failed:", err)
        // The English catalog ships in the cached boot scripts for offline use.
        setCatalog({ locale: "en", messages: getFallbackMessages() })
      })
    return () => {
      cancelled = true
    }
  }, [appLocale])

  const activeIntlLocale = catalog ? toIntlLocale(catalog.locale) : null
  useEffect(() => {
    if (!activeIntlLocale) return
    document.documentElement.lang = activeIntlLocale
    document.documentElement.dir = activeIntlLocale === "ar" ? "rtl" : "ltr"
  }, [activeIntlLocale])

  const contextValue = useMemo<AppI18nContextValue>(
    () => ({
      appLocale,
      languageSettings,
      languageSettingsLoaded,
      setLanguageSettings,
    }),
    [appLocale, languageSettings, languageSettingsLoaded, setLanguageSettings]
  )

  if (!catalog || !activeIntlLocale) return <AppBootLoading />

  return (
    <AppI18nContext.Provider value={contextValue}>
      <NextIntlClientProvider
        locale={activeIntlLocale}
        messages={catalog.messages}
      >
        {children}
      </NextIntlClientProvider>
    </AppI18nContext.Provider>
  )
}

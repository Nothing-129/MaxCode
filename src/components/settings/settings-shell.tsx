"use client"

import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
  InputGroupButton,
} from "@/components/ui/input-group"
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { SidebarWordmark } from "@/components/layout/sidebar-wordmark"
import {
  ArrowLeft,
  Search,
  X,
  Palette,
  SlidersHorizontal,
  Bot,
  Blocks,
  MessageSquareText,
  Keyboard,
  GitBranch,
  MessagesSquare,
  Globe,
  ScrollText,
  Monitor,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { usePathname } from "next/navigation"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { AppToaster } from "@/components/ui/app-toaster"
import { cn } from "@/lib/utils"
import { detectEnvironment } from "@/lib/transport/detect"
import { SettingsAbout } from "./settings-about"
import { AppTitleBar } from "@/components/layout/app-title-bar"
import { useIsMobile } from "@/hooks/use-mobile"
import { useSurfaceTransition } from "@/hooks/use-surface-transition"
import { SettingsHelpContext } from "@/components/shared/settings-help"
import {
  SETTINGS_SEARCH_ENTRIES,
  findSettingTarget,
  searchSettings,
  type SettingSearchResult,
} from "./settings-search"

interface SettingsNavItem {
  href: string
  dividerAfter?: boolean
  icon: typeof Search
  labelKey:
    | "general"
    | "appearance"
    | "agents"
    | "skill_packs"
    | "quick_messages"
    | "shortcuts"
    | "version_control"
    | "chat_channels"
    | "system"
    | "web_service"
    | "logs"
}

const SETTINGS_NAV_ITEMS: SettingsNavItem[] = [
  {
    href: "/settings/appearance",
    labelKey: "appearance",
    icon: Palette,
  },
  {
    href: "/settings/general",
    labelKey: "general",
    icon: SlidersHorizontal,
  },
  {
    href: "/settings/shortcuts",
    labelKey: "shortcuts",
    icon: Keyboard,
    dividerAfter: true,
  },
  {
    href: "/settings/agents",
    labelKey: "agents",
    icon: Bot,
  },
  {
    href: "/settings/skill-packs",
    labelKey: "skill_packs",
    icon: Blocks,
  },
  {
    href: "/settings/quick-messages",
    labelKey: "quick_messages",
    icon: MessageSquareText,
  },
  {
    href: "/settings/version-control",
    labelKey: "version_control",
    icon: GitBranch,
  },
  {
    href: "/settings/chat-channels",
    labelKey: "chat_channels",
    icon: MessagesSquare,
    dividerAfter: true,
  },
  {
    href: "/settings/web-service",
    labelKey: "web_service",
    icon: Globe,
  },
  {
    href: "/settings/logs",
    labelKey: "logs",
    icon: ScrollText,
  },
  {
    href: "/settings/system",
    labelKey: "system",
    icon: Monitor,
  },
]

interface SettingsShellProps {
  children: ReactNode
  activePath?: string
  onNavigate?: (href: string) => void
  onBack?: () => void
}

function normalizePath(path: string): string {
  const noSuffix = path.replace(/\/index\.html$/, "").replace(/\.html$/, "")
  const noTrailingSlash = noSuffix.replace(/\/+$/, "")
  return noTrailingSlash || "/"
}

function isWindowsRuntime(): boolean {
  if (typeof navigator === "undefined") return false
  const platform = navigator.platform.toLowerCase()
  const userAgent = navigator.userAgent.toLowerCase()
  return platform.includes("win") || userAgent.includes("windows")
}

export function SettingsShell({
  children,
  activePath,
  onNavigate,
  onBack,
}: SettingsShellProps) {
  const t = useTranslations("SettingsShell")
  const translate = useTranslations()
  const pathname = usePathname()
  const router = useRouter()
  const normalizedPathname = normalizePath(activePath ?? pathname)
  const isMobile = useIsMobile()
  const activeCategory = useRef<HTMLButtonElement>(null)
  const [query, setQuery] = useState("")
  const searchInput = useRef<HTMLInputElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  useSurfaceTransition(contentRef, normalizedPathname)
  const [searchTarget, setSearchTarget] = useState<{ id: string } | null>(
    () => {
      if (typeof window === "undefined") return null
      const id = new URLSearchParams(window.location.search).get("setting")
      return id ? { id } : null
    }
  )
  const [missingTarget, setMissingTarget] = useState<string | null>(null)
  const web = detectEnvironment() === "web"
  const visibleNavItems = SETTINGS_NAV_ITEMS.filter(
    (item) => !(item.labelKey === "web_service" && web)
  )
  const searchEntries = useMemo<SettingSearchResult[]>(() => {
    const navItems = SETTINGS_NAV_ITEMS.filter(
      (item) => !(item.labelKey === "web_service" && web)
    )
    const pages = navItems.map((item) => ({
      id: `page-${item.labelKey}`,
      page: item.href.split("/").pop()!,
      label: t(`nav.${item.labelKey}`),
      category: "",
      description: "",
    }))
    const settings = SETTINGS_SEARCH_ENTRIES.flatMap((entry) => {
      const category = navItems.find(
        (item) => item.href === `/settings/${entry.page}`
      )
      if (!category || (entry.desktopOnly && web)) return []
      return [
        {
          ...entry,
          label: entry.title ?? translate(entry.titleKey!),
          description: entry.descriptionKey
            ? translate(entry.descriptionKey)
            : "",
          category: t(`nav.${category.labelKey}`),
        },
      ]
    })
    return [...pages, ...settings]
  }, [t, translate, web])
  const results = searchSettings(searchEntries, query)

  useEffect(() => {
    activeCategory.current?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    })
  }, [isMobile, normalizedPathname])

  useEffect(() => {
    const previous = document.title
    document.title = `${t("title")} - MaxCode`
    return () => {
      document.title = previous
    }
  }, [t])

  const navigateTo = useCallback(
    (href: string, settingId?: string) => {
      if (typeof window === "undefined") return
      if (isMobile) setQuery("")
      setMissingTarget(null)
      setSearchTarget(settingId ? { id: settingId } : null)

      if (onNavigate) {
        onNavigate(href)
        return
      }
      const target = normalizePath(href)
      const current = normalizePath(window.location.pathname)
      if (current === target) {
        return
      }

      // Preserve query parameters when navigating between settings pages.
      const params = new URLSearchParams(window.location.search)
      if (settingId) params.set("setting", settingId)
      else params.delete("setting")
      const search = params.toString()
      const fullTarget = search ? `${target}?${search}` : target

      if (isWindowsRuntime()) {
        window.location.assign(fullTarget)
        return
      }

      router.push(fullTarget)
    },
    [router, isMobile, onNavigate]
  )

  useEffect(() => {
    const root = contentRef.current
    const entry = searchEntries.find((item) => item.id === searchTarget?.id)
    if (!root || !entry || normalizedPathname !== `/settings/${entry.page}`)
      return
    let target: HTMLElement | null = null
    let oldTabIndex: string | null = null
    let highlightTimer: ReturnType<typeof setTimeout> | undefined
    const reveal = () => {
      if (target) return
      const found = findSettingTarget(root, entry)
      if (!found) return
      target = found
      observer.disconnect()
      clearTimeout(deadline)
      // These are navigation/disclosure controls only. Never activate a
      // setting's switch, submit button, or editable value while locating it.
      if (entry.agentType || entry.tab) found.click()
      found
        .querySelector<HTMLElement>(
          '[data-slot="collapsible-trigger"][data-state="closed"]'
        )
        ?.click()
      oldTabIndex = found.getAttribute("tabindex")
      found.setAttribute("tabindex", "-1")
      found.setAttribute("data-settings-search-highlight", "")
      found.scrollIntoView({ block: "center", behavior: "auto" })
      found.focus({ preventScroll: true })
      highlightTimer = setTimeout(
        () => found.removeAttribute("data-settings-search-highlight"),
        3000
      )
    }
    const observer = new MutationObserver(reveal)
    const deadline = setTimeout(() => {
      observer.disconnect()
      setMissingTarget(entry.id)
    }, 10000)
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "inert", "data-state"],
    })
    // Wait for the destination page to mount before locating its setting.
    const frame = requestAnimationFrame(reveal)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(deadline)
      clearTimeout(highlightTimer)
      observer.disconnect()
      if (target) {
        target.removeAttribute("data-settings-search-highlight")
        if (oldTabIndex === null) target.removeAttribute("tabindex")
        else target.setAttribute("tabindex", oldTabIndex)
      }
    }
  }, [searchTarget, searchEntries, normalizedPathname])

  const openResult = (result: SettingSearchResult) => {
    navigateTo(`/settings/${result.page}`, result.id)
  }

  const searchField = (
    <InputGroup className="settings-search">
      <InputGroupAddon className="p-0">
        <Search aria-hidden="true" className="size-3.5" />
      </InputGroupAddon>
      <InputGroupInput
        ref={searchInput}
        className="px-0"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === "Escape" && query) {
            event.preventDefault()
            event.stopPropagation()
            setQuery("")
          } else if (event.key === "Enter" && results[0]) {
            event.preventDefault()
            openResult(results[0])
          }
        }}
        placeholder={t("searchSettings")}
        aria-label={t("searchSettings")}
      />
      {query && (
        <InputGroupAddon align="inline-end" className="p-0">
          <InputGroupButton
            size="icon-xs"
            aria-label={t("clearSearch")}
            title={t("clearSearch")}
            onClick={() => {
              setQuery("")
              searchInput.current?.focus()
            }}
          >
            <X aria-hidden="true" />
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
  )
  const navigationList = (
    <>
      <div className="px-3 pb-2 text-xs text-muted-foreground">
        {query.trim()
          ? t("searchResults", { count: results.length })
          : t("preferences")}
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <nav aria-label={t("title")} className="space-y-0.5">
          {query.trim() ? (
            results.length ? (
              results.map((result) => (
                <button
                  key={result.id}
                  type="button"
                  onClick={() => openResult(result)}
                  aria-current={
                    !result.category &&
                    normalizedPathname === `/settings/${result.page}`
                      ? "page"
                      : undefined
                  }
                  className="flex min-h-8 w-full flex-col justify-center gap-1 rounded-md px-2 py-1.5 text-start hover:bg-interaction-hover focus-visible:ring-1 focus-visible:ring-ring aria-[current=page]:bg-foreground/[0.075] pointer-coarse:min-h-11"
                >
                  <span className="text-sm font-medium">{result.label}</span>
                  {result.category && (
                    <span className="text-xs text-muted-foreground">
                      {result.category}
                    </span>
                  )}
                  {result.description && (
                    <span className="line-clamp-2 text-xs text-muted-foreground">
                      {result.description}
                    </span>
                  )}
                </button>
              ))
            ) : (
              <p
                role="status"
                className="px-2 py-4 text-sm text-muted-foreground"
              >
                {t("searchEmpty")}
              </p>
            )
          ) : (
            visibleNavItems.map((item) => {
              const translationKey = `nav.${item.labelKey}` as const
              const active =
                normalizedPathname === item.href ||
                normalizedPathname.startsWith(`${item.href}/`)
              return (
                <Fragment key={item.href}>
                  <Button
                    variant="ghost"
                    size="sm"
                    className={cn(
                      "h-auto min-h-9 w-full justify-start gap-3 rounded-lg border-0 px-3 py-2 text-start text-sm font-normal whitespace-normal text-sidebar-foreground/80 pointer-coarse:min-h-11",
                      active &&
                        "bg-foreground/[0.075] font-medium text-foreground hover:bg-foreground/10"
                    )}
                    type="button"
                    onClick={() => navigateTo(item.href)}
                    aria-current={active ? "page" : undefined}
                  >
                    <item.icon
                      aria-hidden="true"
                      strokeWidth={1.6}
                      className="size-4 shrink-0"
                    />
                    {t(translationKey)}
                  </Button>
                  {item.dividerAfter && (
                    <hr className="mx-3 my-3 border-sidebar-border/70" />
                  )}
                </Fragment>
              )
            })
          )}
        </nav>
      </ScrollArea>
    </>
  )
  const returnToApp = onBack ?? (() => navigateTo("/workspace"))
  const mobileSearch = isMobile && !!query.trim()

  return (
    <div
      data-settings-surface=""
      className={cn(
        "flex flex-col overflow-hidden bg-background text-foreground md:bg-(--conversation-sidebar)",
        isMobile
          ? "fixed inset-0 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
          : "h-screen supports-[height:100dvh]:h-dvh"
      )}
    >
      {!web ? (
        <div data-drag-region className="h-10 shrink-0 settings-drag-strip" />
      ) : isMobile ? (
        <AppTitleBar
          left={
            <Button
              variant="ghost"
              className="min-h-11 px-1.5"
              onClick={returnToApp}
            >
              <ArrowLeft className="size-4 rtl:rotate-180" />
              {t("backToApp")}
            </Button>
          }
          center={
            <div className="text-sm font-bold tracking-tight">{t("title")}</div>
          }
        />
      ) : null}

      {isMobile && (
        <div data-settings-navigation="mobile" className="shrink-0 px-3 pt-2">
          {searchField}
        </div>
      )}
      {isMobile && (
        <div className="flex shrink-0 items-center gap-1 border-b border-border/70 bg-background px-2">
          {!web && (
            <Button
              variant="ghost"
              size="icon"
              className="size-11"
              aria-label={t("backToApp")}
              onClick={returnToApp}
            >
              <ArrowLeft className="size-4 rtl:rotate-180" />
            </Button>
          )}
          <nav
            aria-label={t("categories")}
            className="no-scrollbar flex min-w-0 flex-1 overflow-x-auto overscroll-x-contain"
          >
            {visibleNavItems.map((item) => {
              const active = normalizedPathname === item.href
              return (
                <button
                  key={item.href}
                  ref={active ? activeCategory : undefined}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => navigateTo(item.href)}
                  className={cn(
                    "relative min-h-11 shrink-0 whitespace-nowrap px-3 text-sm text-muted-foreground hover:text-foreground focus-visible:-outline-offset-2",
                    active && "font-semibold text-foreground"
                  )}
                >
                  {t(`nav.${item.labelKey}`)}
                  {active && (
                    <span
                      aria-hidden
                      className="absolute inset-x-3 bottom-0 rounded-full border-b-2 border-current"
                    />
                  )}
                </button>
              )
            })}
          </nav>
        </div>
      )}

      <div className="mx-auto flex min-h-0 w-full max-w-(--settings-width) flex-1 bg-background">
        {/* Desktop sidebar */}
        {!isMobile && (
          <aside className="flex min-h-0 w-(--settings-rail-width) shrink-0 flex-col border-e border-sidebar-border/60 bg-(--conversation-sidebar) px-3 pt-(--settings-top) pb-3">
            <div
              data-settings-navigation=""
              className="flex min-h-0 flex-1 flex-col"
            >
              <div className="flex items-center gap-2 px-1 pb-5">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("backToApp")}
                  title={t("backToApp")}
                  onClick={returnToApp}
                >
                  <ArrowLeft className="size-4 rtl:rotate-180" />
                </Button>
                <SidebarWordmark compact />
                <span className="min-w-0 truncate border-s border-sidebar-border ps-2 text-sm text-muted-foreground">
                  {t("title")}
                </span>
              </div>
              {searchField}
              {navigationList}
              <SettingsAbout />
            </div>
          </aside>
        )}

        <section className="flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden">
          {mobileSearch && (
            <div className="flex min-h-0 flex-1 flex-col px-3 py-2">
              {navigationList}
            </div>
          )}
          {!mobileSearch && missingTarget === searchTarget?.id && (
            <p
              role="status"
              className="px-4 py-2 text-sm text-muted-foreground"
            >
              {t("searchTargetUnavailable")}
            </p>
          )}
          <div
            ref={contentRef}
            hidden={mobileSearch}
            inert={mobileSearch}
            className={cn(
              "settings-content min-h-0 w-full flex-1",
              onBack && "pt-0"
            )}
          >
            <SettingsHelpContext value={true}>{children}</SettingsHelpContext>
          </div>
          {isMobile &&
            !mobileSearch &&
            normalizedPathname === "/settings/system" && (
              <div className="shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                <SettingsAbout />
              </div>
            )}
        </section>
      </div>
      <AppToaster position="bottom-right" closeButton duration={4000} />
    </div>
  )
}

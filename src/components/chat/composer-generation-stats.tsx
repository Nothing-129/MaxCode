"use client"

import { useLayoutEffect, useMemo, useRef, useState } from "react"
import type { TokenCountAccumulator } from "@/lib/token-speed"
import { useTranslations } from "next-intl"
import type { LiveMessage } from "@/contexts/acp-connections-context"
import { useTabStore } from "@/contexts/tab-context"
import {
  addGenerationStats,
  generationStatsFromLiveMessage,
} from "@/lib/live-generation-stats"
import type { DbConversationDetail, GenerationStats } from "@/lib/types"
import {
  selectTimelineTurns,
  useConversationRuntimeStore,
  type ConversationTimelineTurn,
  type ConversationRuntimeSession,
} from "@/stores/conversation-runtime-store"

// The timeline itself is keyed by the immutable session object. Other tabs
// can emit many updates without changing this session or its prompt count.
const countsBySession = new WeakMap<ConversationRuntimeSession, number | null>()

/** Count user prompts, including deduplicated local sends and unloaded history. */
export function getConversationRoundCount(
  detail: DbConversationDetail | null,
  timeline: readonly ConversationTimelineTurn[]
): number | null {
  const loadedUsers =
    detail?.turns.filter((turn) => turn.role === "user").length ?? 0
  // An older server may omit the total for a partial transcript. Do not
  // mislabel the loaded tail as the whole conversation's round count.
  if ((detail?.turns_offset ?? 0) > 0 && detail?.user_turns_total == null) {
    return null
  }
  const unseenUsers = Math.max(
    0,
    (detail?.user_turns_total ?? loadedUsers) - loadedUsers
  )
  return (
    unseenUsers + timeline.filter(({ turn }) => turn.role === "user").length
  )
}

/** DeepSeek Harness's compact whole-session duration formatter. */
export function formatGenerationDuration(ms: number): string {
  const seconds = Math.max(0, ms) / 1_000
  if (seconds < 60) return `${Math.round(seconds * 10) / 10}s`
  const wholeSeconds = Math.round(seconds)
  return `${Math.floor(wholeSeconds / 60)}m${wholeSeconds % 60}s`
}

/** DeepSeek Harness shows whole tok/s from ten up, one decimal below. */
export function formatGenerationThroughput(tokensPerSecond: number): string {
  const value = Math.max(0, tokensPerSecond)
  return String(value >= 10 ? Math.round(value) : Math.round(value * 10) / 10)
}

export function getGenerationFigures(stats: GenerationStats): {
  averageTtft: string | null
  throughput: string | null
} {
  return {
    averageTtft:
      stats.ttft_steps > 0
        ? formatGenerationDuration(stats.ttft_ms / stats.ttft_steps)
        : null,
    throughput:
      stats.decode_ms > 0
        ? formatGenerationThroughput(
            stats.decode_tokens / (stats.decode_ms / 1_000)
          )
        : null,
  }
}

/**
 * Include the current streaming turn before COMPLETE_TURN promotes it. Using
 * the latest observed token timestamp keeps render pure while making a new
 * conversation's figures appear as soon as output starts.
 */
export function getDisplayedGenerationStats(
  completed: GenerationStats | null,
  liveMessage: LiveMessage | null,
  providerOutputTokens?: number | null,
  counters?: TokenCountAccumulator[]
): GenerationStats | null {
  const exactCompleted = capEstimatedTokensToProviderTotal(
    completed,
    providerOutputTokens
  )
  if (!liveMessage) return exactCompleted
  const latestObservedAt = liveMessage.generationTiming?.steps.reduce(
    (latest, step) =>
      Math.max(
        latest,
        step.lastTokenAt ?? step.firstTokenAt ?? step.startedAt ?? 0
      ),
    liveMessage.startedAt
  )
  return addGenerationStats(
    exactCompleted,
    generationStatsFromLiveMessage(
      liveMessage,
      latestObservedAt ?? liveMessage.startedAt,
      counters
    )
  )
}

/**
 * ACP has no per-step usage, so live turns initially use a text estimate.
 * Once the native parser supplies the provider's cumulative output usage, it
 * is a hard upper bound for every completed turn observed in this session.
 */
export function capEstimatedTokensToProviderTotal(
  stats: GenerationStats | null,
  providerOutputTokens?: number | null
): GenerationStats | null {
  if (
    !stats ||
    providerOutputTokens == null ||
    !Number.isFinite(providerOutputTokens) ||
    providerOutputTokens <= 0 ||
    stats.decode_tokens <= providerOutputTokens
  ) {
    return stats
  }
  return {
    ...stats,
    decode_tokens: Math.floor(providerOutputTokens),
  }
}

interface GenerationStatsFitInput {
  rowWidth: number
  rowPadding: number
  leftWidth: number
  outerGap: number
  rightControlWidths: number[]
  rightGap: number
  statsWidth: number
}

export type GenerationStatsDisplayMode = "full" | "throughput" | "hidden"

export function chooseGenerationStatsDisplayMode(
  fullFits: boolean,
  throughputFits: boolean
): GenerationStatsDisplayMode {
  if (fullFits) return "full"
  if (throughputFits) return "throughput"
  return "hidden"
}

/** True when the complete label fits without shrinking or crossing the RHS. */
export function canShowGenerationStats({
  rowWidth,
  rowPadding,
  leftWidth,
  outerGap,
  rightControlWidths,
  rightGap,
  statsWidth,
}: GenerationStatsFitInput): boolean {
  const available = rowWidth - rowPadding
  const rightChildren = rightControlWidths.length + 1
  const required =
    leftWidth +
    outerGap +
    rightControlWidths.reduce((sum, width) => sum + width, 0) +
    statsWidth +
    rightGap * Math.max(0, rightChildren - 1)
  return required <= available
}

/** Drop the amount before context, preserving navigation and connection controls. */
export function chooseComposerUsageDisplayMode(
  available: number,
  contextWidth: number,
  costWidth: number
): "full" | "context" | "hidden" {
  if (contextWidth + costWidth <= available) return "full"
  if (contextWidth <= available) return "context"
  return "hidden"
}

function cssPixels(value: string): number {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * Whole-session first-token latency and decode speed in the trailing metrics.
 * DeepSeek history supplies provider-exact figures; active ACP conversations
 * add browser-observed step boundaries and the same output-token estimator as
 * the live speed chip. The label is rendered only when its measured row fits.
 */
export function ComposerGenerationStats({ tabId }: { tabId: string | null }) {
  const t = useTranslations("Folder.chat.generationStats")
  const labelRef = useRef<HTMLSpanElement>(null)
  const fullMeasureRef = useRef<HTMLSpanElement>(null)
  const throughputMeasureRef = useRef<HTMLSpanElement>(null)
  const [displayMode, setDisplayMode] =
    useState<GenerationStatsDisplayMode>("hidden")
  const runtimeConversationId = useTabStore((state) => {
    const tab = state.tabs.find((item) => item.id === tabId)
    if (!tab || tab.kind !== "conversation") return null
    return tab.runtimeConversationId ?? tab.conversationId ?? null
  })
  const roundCount = useConversationRuntimeStore((state) => {
    if (runtimeConversationId == null) return 0
    const session = state.byConversationId.get(runtimeConversationId)
    if (!session) return 0
    const cached = countsBySession.get(session)
    if (cached !== undefined) return cached
    const count = getConversationRoundCount(
      session.detail ?? null,
      selectTimelineTurns(state, runtimeConversationId)
    )
    countsBySession.set(session, count)
    return count
  })
  const completedStats = useConversationRuntimeStore((state) =>
    runtimeConversationId != null
      ? (state.byConversationId.get(runtimeConversationId)?.sessionStats
          ?.generation_stats ?? null)
      : null
  )
  const providerOutputTokens = useConversationRuntimeStore((state) =>
    runtimeConversationId != null
      ? (state.byConversationId.get(runtimeConversationId)?.sessionStats
          ?.total_usage?.output_tokens ?? null)
      : null
  )
  const liveMessage = useConversationRuntimeStore((state) =>
    runtimeConversationId != null
      ? (state.byConversationId.get(runtimeConversationId)?.liveMessage ?? null)
      : null
  )
  // Drop all retained prefixes when a reply finishes or is replaced.
  const replyId = liveMessage?.id
  const counters = useMemo<TokenCountAccumulator[] | undefined>(
    () => (replyId == null ? undefined : []),
    [replyId]
  )
  const stats = getDisplayedGenerationStats(
    completedStats,
    liveMessage,
    providerOutputTokens,
    counters
  )

  const figures = stats
    ? getGenerationFigures(stats)
    : { averageTtft: null, throughput: null }
  const parts = [
    roundCount != null && roundCount > 0
      ? t("roundCount", { count: roundCount })
      : null,
    figures.averageTtft
      ? t("ttftAverage", { duration: figures.averageTtft })
      : null,
    figures.throughput
      ? t("tokensPerSecond", { throughput: figures.throughput })
      : null,
  ].filter((part): part is string => part !== null)
  const fullLabel = parts.join(" · ")
  const throughputLabel = figures.throughput
    ? t("tokensPerSecond", { throughput: figures.throughput })
    : ""
  const hasThroughput = throughputLabel.length > 0
  const fallbackLabel = typeof ResizeObserver === "undefined" ? fullLabel : ""

  useLayoutEffect(() => {
    const labelElement = labelRef.current
    const fullMeasure = fullMeasureRef.current
    const throughputMeasure = throughputMeasureRef.current
    const right = labelElement?.parentElement
    const row = right?.parentElement
    const left = row?.children.item(0)
    if (
      !labelElement ||
      !fullMeasure ||
      !throughputMeasure ||
      !right ||
      !row ||
      !(left instanceof HTMLElement)
    ) {
      return
    }

    const measure = () => {
      const rowStyle = getComputedStyle(row)
      const rightStyle = getComputedStyle(right)
      const controls = Array.from(right.children).filter(
        (child): child is HTMLElement =>
          child instanceof HTMLElement && child.dataset.generationStats == null
      )
      let separatorWidth = controls.some((control) =>
        control.hasAttribute("data-composer-usage")
      )
        ? cssPixels(rightStyle.fontSize) +
          cssPixels(getComputedStyle(document.documentElement).fontSize) / 2
        : 0
      const usage = controls.find((control) =>
        control.hasAttribute("data-composer-usage")
      )
      const cost = usage?.querySelector<HTMLElement>(
        "[data-composer-cost-group]"
      )
      if (usage && cost) {
        // Always measure the full content so growing the row restores values.
        usage.style.display = "inline-flex"
        cost.style.display = "inline-flex"
        const width = (element: HTMLElement) => {
          const style = getComputedStyle(element)
          return (
            element.getBoundingClientRect().width +
            cssPixels(style.marginLeft) +
            cssPixels(style.marginRight)
          )
        }
        const available =
          row.clientWidth -
          cssPixels(rowStyle.paddingLeft) -
          cssPixels(rowStyle.paddingRight) -
          Math.max(left.getBoundingClientRect().width, left.scrollWidth) -
          cssPixels(rowStyle.columnGap) -
          controls
            .filter((control) => control !== usage)
            .reduce((sum, control) => sum + width(control), 0) -
          cssPixels(rightStyle.paddingRight)
        const costWidth = width(cost)
        const contextWidth =
          width(usage) -
          costWidth -
          (labelElement.getAttribute("aria-hidden") === "false"
            ? separatorWidth
            : 0)
        const mode = chooseComposerUsageDisplayMode(
          available,
          contextWidth,
          costWidth
        )
        cost.style.display = mode === "full" ? "inline-flex" : "none"
        usage.style.display = mode === "hidden" ? "none" : "inline-flex"
        if (mode === "hidden") separatorWidth = 0
      }
      const fit = (statsWidth: number) =>
        canShowGenerationStats({
          rowWidth: row.clientWidth,
          rowPadding:
            cssPixels(rowStyle.paddingLeft) + cssPixels(rowStyle.paddingRight),
          leftWidth: Math.max(
            left.getBoundingClientRect().width,
            left.scrollWidth
          ),
          outerGap: cssPixels(rowStyle.columnGap),
          rightControlWidths: controls.map((control) => {
            const style = getComputedStyle(control)
            return (
              Math.max(
                control.getBoundingClientRect().width,
                control.scrollWidth
              ) +
              cssPixels(style.marginLeft) +
              cssPixels(style.marginRight) -
              (control.hasAttribute("data-composer-usage") &&
              labelElement.getAttribute("aria-hidden") === "false"
                ? separatorWidth
                : 0)
            )
          }),
          rightGap: cssPixels(rightStyle.columnGap),
          statsWidth: statsWidth + separatorWidth,
        })
      setDisplayMode(
        chooseGenerationStatsDisplayMode(
          fit(fullMeasure.getBoundingClientRect().width),
          hasThroughput && fit(throughputMeasure.getBoundingClientRect().width)
        )
      )
    }

    measure()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    observer.observe(left)
    // Throughput can change on every delta. Measure the row only when the
    // rendered width changes, keeping the observers mounted across updates.
    observer.observe(fullMeasure)
    observer.observe(throughputMeasure)
    for (const control of Array.from(right.children)) {
      if (
        control instanceof HTMLElement &&
        control.dataset.generationStats == null
      ) {
        observer.observe(control)
      }
    }
    const mutations = new MutationObserver((records) => {
      // Other controls may change while hidden and report no resize.
      if (
        records.some(
          ({ target }) =>
            !labelElement.contains(target) &&
            !fullMeasure.contains(target) &&
            !throughputMeasure.contains(target)
        )
      ) {
        measure()
      }
    })
    mutations.observe(row, {
      childList: true,
      subtree: true,
      characterData: true,
    })
    return () => {
      observer.disconnect()
      mutations.disconnect()
    }
  }, [hasThroughput, fallbackLabel])

  const displayedParts =
    displayMode === "throughput" ? [throughputLabel] : parts
  const isVisible = !!fullLabel && displayMode !== "hidden"

  return (
    <>
      <span
        ref={labelRef}
        data-generation-stats="visible"
        className={
          isVisible
            ? "inline-flex h-6 shrink-0 items-center whitespace-nowrap tabular-nums"
            : "pointer-events-none fixed start-[-9999px] top-0 invisible whitespace-nowrap"
        }
        title={fullLabel}
        aria-hidden={!isVisible}
      >
        <GenerationMetricItems parts={displayedParts} />
      </span>
      <span
        ref={fullMeasureRef}
        data-generation-stats="measure-full"
        className="pointer-events-none fixed start-[-9999px] top-0 invisible whitespace-nowrap tabular-nums"
        aria-hidden="true"
      >
        <GenerationMetricItems parts={parts} />
      </span>
      <span
        ref={throughputMeasureRef}
        data-generation-stats="measure-throughput"
        className="pointer-events-none fixed start-[-9999px] top-0 invisible whitespace-nowrap tabular-nums"
        aria-hidden="true"
      >
        <GenerationMetricItems parts={[throughputLabel]} />
      </span>
    </>
  )
}

/** Identical layout for visible metrics and width measurement. */
export function GenerationMetricItems({ parts }: { parts: string[] }) {
  return (
    <span className="inline-flex items-center leading-6">
      {parts.map((part, index) => (
        <span
          key={index}
          className="inline-flex items-center"
          data-generation-metric=""
        >
          {index > 0 && (
            <span aria-hidden="true" className="mx-1 opacity-40">
              ｜
            </span>
          )}
          {part}
        </span>
      ))}
    </span>
  )
}

"use client"

import { useState, type Key, type ReactElement } from "react"
import {
  Virtualizer,
  type VirtualizerProps,
  type CustomContainerComponentProps,
} from "virtua"

// Virtua normally disables pointer events until scrolling settles. Keep
// controls clickable during a scroll or while a reply is streaming.
export function InteractiveVirtualContainer({
  style,
  children,
  ref,
}: CustomContainerComponentProps) {
  return (
    <div ref={ref} style={{ ...style, pointerEvents: undefined }}>
      {children}
    </div>
  )
}

type Props<T> = Pick<
  VirtualizerProps<T>,
  "bufferSize" | "itemSize" | "scrollRef" | "startMargin"
> & {
  data: readonly T[]
  currentIndex: number
  getKey: (item: T) => Key
  children: (item: T, index: number) => ReactElement
}

/** Keep keyboard entry points, aria-current and the last interaction in the
 * DOM, even if scrolling or a data refresh moves them outside the viewport. */
export function FocusableVirtualizer<T>({
  data,
  currentIndex,
  getKey,
  children,
  ...props
}: Props<T>) {
  const [anchor, setAnchor] = useState<Key | null>(null)
  if (!data.length) return null
  const keepMounted = [0, data.length - 1]
  if (currentIndex >= 0) keepMounted.push(currentIndex)
  if (anchor != null) {
    const index = data.findIndex((item) => getKey(item) === anchor)
    if (index >= 0) {
      // Keep both neighbours so Tab and Shift+Tab move one row at a time.
      if (index > 0) keepMounted.push(index - 1)
      keepMounted.push(index)
      if (index + 1 < data.length) keepMounted.push(index + 1)
    }
  }
  return (
    <Virtualizer
      {...props}
      as={InteractiveVirtualContainer}
      data={data}
      keepMounted={keepMounted}
    >
      {(item, index) => {
        const key = getKey(item)
        // A context menu can move focus to a portal owned by the row.
        const retain = () => setAnchor(key)
        return (
          <div key={key} onFocus={retain} onPointerDown={retain}>
            {children(item, index)}
          </div>
        )
      }}
    </Virtualizer>
  )
}

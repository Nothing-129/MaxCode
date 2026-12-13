import { memo, useState } from "react"
import type { ExtraProps } from "streamdown"

type Element = NonNullable<ExtraProps["node"]>

// Run after sanitization. Keep the Markdown tree intact, including the raw
// text consumed by the code, math and local image renderers.
function wrapText(parent: Pick<Element, "children">) {
  for (const [index, node] of parent.children.entries()) {
    if (node.type === "text" && node.value.trim()) {
      parent.children[index] = {
        type: "element",
        tagName: "maxcode-stream-text",
        properties: {},
        children: [node],
      }
    } else if (node.type === "element") {
      const { tagName, properties } = node
      if (
        tagName === "pre" ||
        tagName === "svg" ||
        tagName === "math" ||
        tagName === "annotation" ||
        properties.dataMaxcodeLocalImage ||
        properties["data-maxcode-local-image"] ||
        (tagName === "code" && String(properties.className).includes("math"))
      ) {
        continue
      }
      if (tagName === "li") properties["data-sd-animate-marker"] = true
      if (tagName === "img" || tagName === "hr" || tagName === "input") {
        properties["data-sd-animate"] = true
      }
      wrapText(node)
    }
  }
}

export function rehypeStreamingText() {
  return wrapText
}

// At most one reveal every 32 ms. Keep the full 350 ms fade plus a spare
// frame, then fold older runs into a single unstyled text node.
const MAX_RUNS = 12
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

function StreamingText({ children }: { children?: unknown }) {
  const text = typeof children === "string" ? children : ""
  const [previous, setPrevious] = useState({ text, starts: [0] })
  if (previous.text !== text) {
    // A correction or Markdown reparse replaces text immediately. Once the
    // first run has aged out, recreating key 0 would fade the entire prefix.
    let starts: number[] = []
    if (previous.text && text.startsWith(previous.text)) {
      // A delta can extend the preceding grapheme (combining marks, ZWJ).
      // Leave the complete grapheme in the same span.
      const last = graphemes.segment(text).containing(previous.text.length - 1)
      const start = last
        ? last.index + last.segment.length
        : previous.text.length
      starts =
        start < text.length
          ? [...previous.starts, start].slice(-MAX_RUNS)
          : previous.starts
    }
    setPrevious({ text, starts })
    return null
  }

  // A stable key lets each batch finish its original animation even when
  // more text arrives. Characters within a batch have zero stagger.
  const { starts } = previous
  return (
    <>
      {text.slice(0, starts[0])}
      {starts.map((start, i) => (
        <span key={start} data-sd-animate="">
          {text.slice(start, starts[i + 1])}
        </span>
      ))}
    </>
  )
}

export const streamingTextComponents = {
  "maxcode-stream-text": memo(
    StreamingText,
    (a, b) => a.children === b.children
  ),
}

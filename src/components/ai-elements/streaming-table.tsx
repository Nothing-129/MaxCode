import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  memo,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import {
  Block,
  defaultComponents,
  type BlockProps,
  type Components,
} from "streamdown"

const TableBody = defaultComponents.tbody

// Only ordinary GFM pipe tables with independent rows can reuse a prefix.
// The last row is always reparsed, including when a token extends its last cell.
function splitTable(content: string) {
  if (!content.startsWith("|") || /[<>\\[\]$\r]/.test(content)) return
  const lines = content.trimEnd().split("\n")
  if (lines.length <= 10 || lines.length > 2048) return
  const [header, divider] = lines
  if (header.length + divider.length > 2048) return
  const columns = divider.split("|").length - 2
  if (
    columns > 32 ||
    !header.trimEnd().endsWith("|") ||
    !/^\|(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*$/.test(divider) ||
    header.split("|").length !== columns + 2 ||
    !lines.every((line) => line.startsWith("|"))
  )
    return
  return {
    head: header + "\n" + divider + "\n",
    prefix: lines.slice(0, -1).join("\n") + "\n",
    count: lines.length - 2,
    columns,
  }
}

type SavedRows = {
  prefix: string
  rows: ReactNode[]
  components: BlockProps["components"]
  remark: BlockProps["remarkPlugins"]
  rehype: BlockProps["rehypePlugins"]
}

// Scoped to one mounted block. Publish only committed rows. An interrupted
// render, correction or plugin change can always use the full parser.
function createRowCache() {
  let saved: SavedRows | undefined
  return {
    read(props: BlockProps) {
      if (
        saved &&
        saved.components === props.components &&
        saved.remark === props.remarkPlugins &&
        saved.rehype === props.rehypePlugins &&
        props.content.startsWith(saved.prefix)
      )
        return saved
    },
    save(next: SavedRows | undefined) {
      saved = next
    },
  }
}

type Batch = {
  rows: ReactNode[]
  commit: (rows: ReactNode[]) => void
}
const TableBatch = createContext<Batch | null>(null)
export function useExtraTableRows() {
  return useContext(TableBatch)
}

export const StreamingTableBody: Components["tbody"] = ({
  children,
  ...props
}) => {
  const batch = useExtraTableRows()
  const rows = useMemo(() => {
    const result = batch?.rows.slice() ?? []
    // Keep the same keys even on the full parser path. Switching to complex
    // markup must never remount previous rows or restart their text fades.
    Children.forEach(children, (row) => {
      result.push(
        isValidElement(row) ? cloneElement(row, { key: result.length }) : row
      )
    })
    return result
  }, [batch, children])
  useLayoutEffect(() => {
    batch?.commit(rows)
  }, [batch, rows])
  return <TableBody {...props}>{rows}</TableBody>
}

const PipeTableBlock = memo(function PipeTableBlock(props: BlockProps) {
  const [cache] = useState(createRowCache)
  const table = splitTable(props.content)
  const existing = table && cache.read(props)
  const rows =
    table && existing && existing.rows.length < table.count ? existing.rows : []
  const batch = {
    rows,
    commit(next: ReactNode[]) {
      cache.save(
        table && next.length === table.count
          ? {
              prefix: table.prefix,
              rows: next.slice(0, -1),
              components: props.components,
              remark: props.remarkPlugins,
              rehype: props.rehypePlugins,
            }
          : undefined
      )
    },
  }
  // rehype-raw moves GFM's inter-cell whitespace before the table. Retain
  // it there so selection and textContent still match a complete parse.
  const whitespace =
    table && rows.length ? "\n".repeat(rows.length * (table.columns + 2)) : null
  const content =
    table && existing && rows.length
      ? table.head + props.content.slice(existing.prefix.length)
      : props.content
  return (
    <TableBatch.Provider value={table ? batch : null}>
      {whitespace}
      <Block {...props} content={content} />
    </TableBatch.Provider>
  )
})

export function StreamingBlock(props: BlockProps) {
  return props.content.startsWith("|") &&
    !props.dir &&
    props.components?.tbody === StreamingTableBody ? (
    <PipeTableBlock {...props} />
  ) : (
    <Block {...props} />
  )
}

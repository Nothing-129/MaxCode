import { vi } from "vitest"

// jsdom has no layout. Feed the real virtua observer a viewport and row
// sizes, including rows it begins observing only after the first layout.
export function stubVirtualViewport(selector: string, rowHeight: number) {
  const observers = new Set<() => void>()
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly targets = new Set<Element>()
      private viewport?: Element
      constructor(private readonly resize: ResizeObserverCallback) {}
      observe(target: Element) {
        this.targets.add(target)
        if (target.matches(selector)) {
          this.viewport = target
          observers.add(this.measure)
        }
      }
      private measure = () => {
        this.resize(
          Array.from(this.targets, (node) => {
            Object.defineProperty(node, "offsetParent", {
              value: this.viewport,
            })
            return {
              target: node,
              contentRect: {
                width: 280,
                height: node === this.viewport ? 360 : rowHeight,
              },
            } as ResizeObserverEntry
          }),
          this
        )
      }
      unobserve(node: Element) {
        this.targets.delete(node)
        if (node === this.viewport) observers.delete(this.measure)
      }
      disconnect() {
        this.targets.clear()
        observers.delete(this.measure)
      }
    }
  )
  return () => observers.forEach((measure) => measure())
}

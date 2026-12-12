"use client"

import {
  createContext,
  useContext,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react"

interface SearchDialogContextValue {
  open: boolean
  setOpen: Dispatch<SetStateAction<boolean>>
}

const SearchDialogContext = createContext<SearchDialogContextValue | null>(null)

/**
 * Shared open-state for the conversation search command dialog.
 *
 * The dialog itself, and the global ⌘K shortcut that toggles it, are owned by
 * `WorkspaceChromeController`, which stays mounted when the sidebar closes.
 */
export function useSearchDialog() {
  const ctx = useContext(SearchDialogContext)
  if (!ctx) {
    throw new Error("useSearchDialog must be used within SearchDialogProvider")
  }
  return ctx
}

export function SearchDialogProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const value = useMemo<SearchDialogContextValue>(
    () => ({ open, setOpen }),
    [open]
  )

  return (
    <SearchDialogContext.Provider value={value}>
      {children}
    </SearchDialogContext.Provider>
  )
}

import type { ReferenceAttrs } from "../types"

/** One selectable row: the reference to insert plus display hints. */
export interface SuggestionItem {
  /** The reference inserted when this row is chosen. */
  reference: ReferenceAttrs
  /** Secondary line under the label (path, branch, commit message, …). */
  detail?: string | null
  /** Extra text matched against the query, in addition to the label. */
  keywords?: string
}

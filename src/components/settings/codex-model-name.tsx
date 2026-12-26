/** Keep the exact provider ID available when the label only changes casing or spacing. */
export function CodexModelName({ id, name }: { id: string; name: string }) {
  const sameLabel = name.toLowerCase().replace(/\s+/g, "-") === id.toLowerCase()
  return (
    <span className="min-w-0 flex-1 wrap-anywhere text-sm leading-5" title={id}>
      <bdi>{name}</bdi>
      {!sameLabel && (
        <bdi className="block font-mono text-xs text-muted-foreground">
          {id}
        </bdi>
      )}
    </span>
  )
}

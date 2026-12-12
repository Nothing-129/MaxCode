// Keep complete utility names for Tailwind extraction and className overrides.
// "default" is the medium size in the existing Button and Select APIs.
// Read the variable on the SVG. An embedded button can then override its
// input group's icon scale without relying on the order of utility rules.
const autoIcon = "[&_svg:not([class*='size-'])]:size-(--control-icon)"

export const controlSize = {
  xs: {
    height: "h-(--control-xs)",
    square: "size-(--control-xs)",
    icon: `${autoIcon} [--control-icon:--spacing(3)]`,
  },
  sm: {
    height: "h-(--control-sm)",
    square: "size-(--control-sm)",
    icon: `${autoIcon} [--control-icon:--spacing(3.5)]`,
  },
  default: {
    height: "h-(--control-md)",
    square: "size-(--control-md)",
    icon: `${autoIcon} [--control-icon:--spacing(4)]`,
  },
  lg: {
    height: "h-(--control-lg)",
    square: "size-(--control-lg)",
    icon: `${autoIcon} [--control-icon:--spacing(4.5)]`,
  },
} as const

export type ControlSize = keyof typeof controlSize

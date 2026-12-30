/**
 * Scrolls a sideways row just far enough to show all of a control that keyboard focus reached, with its focus ring. The
 * row's padding is the ring's room (`--ring`). Chromium leaves a control with 32px or more in view where it is, which
 * can cut the ring off.
 */
export function showFocused(row: HTMLElement, target: EventTarget | null) {
  if (!(target instanceof HTMLElement) || !target.matches(":focus-visible")) return
  const room = parseFloat(getComputedStyle(row).paddingLeft)
  const edge = row.getBoundingClientRect()
  const { left, right } = target.getBoundingClientRect()
  if (left < edge.left + room) row.scrollLeft -= edge.left + room - left
  else if (right > edge.right - room) row.scrollLeft += right - (edge.right - room)
}

/** A 20px line icon at either end of a menu row. style.css gives it its size and stroke. */
export function MenuIcon({ d, className }: { d: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d={d} />
    </svg>
  )
}

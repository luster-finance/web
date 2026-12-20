// Runs before the parser inserts the first Market card. A native link can leave this
// document before the Market module starts, even while that module is still downloading.
{
  const catalog = document.currentScript?.parentElement
  catalog?.addEventListener("click", (event) => {
    if (
      event.defaultPrevented ||
      event.button ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    )
      return
    const link = event.target instanceof Element ? event.target.closest("a.prize[href]") : null
    if (
      link instanceof HTMLAnchorElement &&
      !link.target &&
      !link.hasAttribute("download") &&
      !link.relList.contains("external")
    )
      catalog.setAttribute("data-departing", "")
  })
}

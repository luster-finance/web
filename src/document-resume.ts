// WebKit stops even data-image loads while replacing a document, and resumes
// them when a failed or empty navigation leaves that document on screen.
// `resumed` hears whether the document had been on its way out.
export function whenDocumentResumes(active: () => boolean, resumed: (wasLeaving: boolean) => void) {
  let wasLeaving = false
  const probe = () => {
    if (!active()) return
    const image = new Image()
    // An image that is loading as the document starts to leave may never answer. That tells nothing, so ask again.
    const silence = window.setTimeout(() => {
      image.onload = image.onerror = null
      probe()
    }, 1000)
    image.onload = () => {
      clearTimeout(silence)
      if (active()) resumed(wasLeaving)
    }
    image.onerror = () => {
      clearTimeout(silence)
      wasLeaving = true
      if (active()) window.setTimeout(probe, 250)
    }
    // A new URL each time: WebKit shows an image it has in memory without a load, even while the document is leaving.
    image.src = `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' id='${Math.random()}' width='1' height='1'/>`
  }
  probe()
}

/** Calls `stays` once this document is staying on screen: it never left, or it was leaving and is back, which `left`
 * tells. It takes two looks in a row without a failure in between. A browser that shows no images may never answer.
 * An inline script passes `resumes`, because a function read as text loses its imports. */
export function whenDocumentStays(
  active: () => boolean,
  stays: (left: boolean) => void,
  resumes = whenDocumentResumes,
) {
  // In the records of WebKit, once a page was leaving, every image that needed a load failed, from the first look, at
  // most 29 ms after the press, until the next page. This is eight times as long. It also delays the error screen of a
  // page that never left.
  const betweenLooks = 250
  let left = false
  const look = (again: boolean) =>
    resumes(active, (wasLeaving) => {
      left ||= wasLeaving
      if (again && !wasLeaving) stays(left)
      else setTimeout(look, betweenLooks, true)
    })
  look(false)
}

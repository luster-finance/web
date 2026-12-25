// WebKit stops even data-image loads while replacing a document, and resumes
// them when a failed or empty navigation leaves that document on screen.
// `resumed` hears whether the document had been on its way out.
export function whenDocumentResumes(active: () => boolean, resumed: (wasLeaving: boolean) => void) {
  let wasLeaving = false
  const probe = () => {
    if (!active()) return
    const image = new Image()
    image.onload = () => {
      if (active()) resumed(wasLeaving)
    }
    image.onerror = () => {
      wasLeaving = true
      if (active()) window.setTimeout(probe, 250)
    }
    // A new URL each time: WebKit shows an image it has in memory without a load, even while the document is leaving.
    image.src = `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' id='${Math.random()}' width='1' height='1'/>`
  }
  probe()
}

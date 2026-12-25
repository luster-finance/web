// WebKit stops even data-image loads while replacing a document, and resumes
// them when a failed or empty navigation leaves that document on screen.
export function whenDocumentResumes(active: () => boolean, resumed: () => void) {
  const probe = () => {
    if (!active()) return
    const image = new Image()
    image.onload = () => {
      if (active()) resumed()
    }
    image.onerror = () => {
      if (active()) window.setTimeout(probe, 250)
    }
    image.src = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='1' height='1'/>"
  }
  probe()
}

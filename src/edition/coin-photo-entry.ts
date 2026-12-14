// Runs as a classic script before the parser inserts the picture, including on a cache hit.
{
  const frame = document.currentScript?.parentElement
  if (frame) {
    for (const eventName of ["load", "error"]) {
      frame.addEventListener(
        eventName,
        (event) => {
          if (event.target instanceof HTMLImageElement)
            void event.target.decode().then(
              () => (frame.dataset.photo = "ready"),
              () => (frame.dataset.photo = "failed"),
            )
        },
        { capture: true, once: true },
      )
    }
    frame.dataset.photo = "pending"
  }
}

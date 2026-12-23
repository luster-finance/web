import { whenIdle } from "../idle"
import { preparePackAudio, switchesOutput } from "./pack-opening/audio-context"

const quietMs = 400
const presses = ["pointerdown", "keydown"]
const inputs = [...presses, "pointermove", "pointerup", "pointercancel", "keyup", "wheel", "scroll"]

// Spinners and the row of recent pulls never stop, and the compositor keeps them moving through the preparation.
const endlessMs = 10_000
const moving = () =>
  document
    .getAnimations()
    .some(
      ({ pending, playState, effect }) =>
        pending ||
        (playState === "running" && Number(effect?.getComputedTiming().endTime) < endlessMs),
    )

/** Prepares the pack's sound in the first pause without input or motion, where the press itself would stop the page.
 * A press that comes sooner opens the sound on its own. */
export function prepareDrawAudio(lifetime: AbortSignal) {
  if (switchesOutput()) return
  const scope = new AbortController()
  const signal = AbortSignal.any([lifetime, scope.signal])
  if (signal.aborted) return
  let held = false
  let quiet: ReturnType<typeof setTimeout> | undefined
  let cancelIdle: (() => void) | undefined
  const cancel = () => {
    clearTimeout(quiet)
    cancelIdle?.()
  }
  function wait() {
    cancel()
    if (held) return
    quiet = setTimeout(() => {
      cancelIdle = whenIdle(() => {
        if (moving()) return wait()
        scope.abort()
        preparePackAudio()
      })
    }, quietMs)
  }
  const onInput = ({ type }: Event) => {
    if (presses.includes(type)) held = true
    else if (["pointerup", "pointercancel", "keyup", "blur"].includes(type)) held = false
    wait()
  }
  for (const type of inputs)
    window.addEventListener(type, onInput, { capture: true, passive: true, signal })
  window.addEventListener("blur", onInput, { signal })
  signal.addEventListener("abort", cancel, { once: true })
  wait()
}

// The four movements of the comparison, frame by frame, as the pack reports them.
import { autoTear, clamp, outCubic } from "../../../../src/edition/pack-opening/effects"

export type Frame = { progress: number; time: number }
const frameMs = 1000 / 60

/** Legs of constant speed (pack widths per second), then the tear the pack finishes on its own. */
function drag(legs: { to: number; speed: number; pause?: number }[]) {
  const frames: Frame[] = [{ progress: 0, time: 0 }]
  let progress = 0
  let time = 0
  const push = () => frames.push({ progress, time })
  for (const { to, speed, pause = 0 } of legs) {
    const direction = Math.sign(to - progress)
    while (progress !== to && progress < 0.985) {
      time += frameMs
      const next = progress + (direction * speed * frameMs) / 1000
      progress = direction > 0 ? Math.min(to, next) : Math.max(to, next)
      push()
    }
    for (let rest = 0; rest < pause; rest += frameMs) {
      time += frameMs
      push()
    }
  }
  return finish(frames, false)
}

function finish(frames: Frame[], auto: boolean) {
  const { progress: from, time: start } = frames.at(-1)!
  const duration = auto ? 700 : Math.max(90, (1 - from) * 240)
  for (let time = frameMs; ; time += frameMs) {
    const t = clamp(time / duration)
    frames.push({
      progress: from + (1 - from) * (auto ? autoTear(t) : outCubic(t)),
      time: start + time,
    })
    if (t === 1) return frames
  }
}

export const gestures = {
  slow: () => drag([{ to: 1, speed: 0.25 }]),
  normal: () => drag([{ to: 1, speed: 1 }]),
  fast: () => drag([{ to: 1, speed: 3 }]),
  stop: () =>
    drag([
      { to: 0.45, speed: 1, pause: 1000 },
      { to: 0.35, speed: 0.6 },
      { to: 1, speed: 1 },
    ]),
  open: () => finish([{ progress: 0, time: 0 }], true),
}
export type Gesture = keyof typeof gestures

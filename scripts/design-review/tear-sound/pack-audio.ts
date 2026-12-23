// The sound of one opening, with the tear replaced. The bell and the sound switch stay the ones of the product.
import { sound, type PackAudio } from "../../../src/edition/pack-opening/effects"
import { tearEngine } from "./engine"
import { grainCount, type Material } from "./material"
import { tearPlayer, type TearPlayer } from "./player"

/** One audio context for every pack on the page. `turn` tells a rest that a later opening has woken the context. */
export type Speaker = { context: AudioContext; turn: number }

/** Set by the recorder in measure/record.ts before the page loads. */
declare global {
  var tearSoundLog: Record<string, unknown>[] | undefined
}

export type TearAudio = PackAudio & {
  /** Gets the material ready while the pack is on screen. Does nothing while the sound is off. */
  prepare(): void
}

/** Without a `load`, the tear is the one the product plays today. */
export function packAudio(
  speaker: Speaker,
  load: (() => Promise<Material>) | null,
  seed: number,
): TearAudio {
  const { context } = speaker
  const engine = tearEngine(grainCount, seed)
  let player: TearPlayer | undefined
  let preparing = false

  const base = sound({
    context,
    rest() {
      const turn = ++speaker.turn
      void Promise.resolve(player?.hush()).then(() => {
        if (turn === speaker.turn) void context.suspend().catch(() => {})
      })
    },
  })

  function prepare() {
    if (!load || !base.enabled || preparing) return
    preparing = true
    void load().then(
      (material) => {
        const start = performance.now()
        player = tearPlayer(context, material, (voice, at, asked) =>
          globalThis.tearSoundLog?.push({
            ...voice,
            now: performance.now(),
            clock: context.currentTime,
            at,
            asked,
          }),
        )
        globalThis.tearSoundLog?.push({ prepared: performance.now() - start })
      },
      // The pack opens without the tear sound. The next time the sound is switched on tries again.
      () => {
        preparing = false
      },
    )
  }
  function activate() {
    if (!base.enabled) return
    speaker.turn++
    base.activate()
  }

  return {
    get enabled() {
      return base.enabled
    },
    toggle() {
      base.toggle()
      engine.reseal()
      prepare()
    },
    prepare,
    activate,
    silence: () => base.silence(),
    close: () => base.close(),
    reveal: (tier) => base.reveal(tier),
    tear(progress, speed) {
      if (!load) base.tear(progress, speed)
    },
    move(progress) {
      if (!load || !base.enabled) return
      const voices = engine.move(progress, performance.now())
      if (context.state === "running") player?.play(voices)
    },
    reseal: () => engine.reseal(),
  }
}

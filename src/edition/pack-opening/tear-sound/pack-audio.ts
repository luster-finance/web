import type { TierId } from "../../../gacha/prizes"
import { packSoundEnabled, savePackSound, type PackSpeaker } from "../audio-context"
import { revealBell } from "../effects"
import { tearEngine } from "./engine"
import { grainCount } from "./material"
import { tearPlayer, type TearPlayer } from "./player"
import { recorded } from "./recorded"

async function loadRecording(context: AudioContext, signal: AbortSignal) {
  const url = new URL("./recorded.m4a", import.meta.url)
  const response = await fetch(url, { signal })
  if (!response.ok) return
  const audio = await context.decodeAudioData(await response.arrayBuffer())
  if (signal.aborted) return
  const { material, steps } = recorded(audio.getChannelData(0), audio.sampleRate)
  for (const _ of steps) {
    await new Promise<void>((resolve) => setTimeout(resolve))
    if (signal.aborted) return
  }
  return tearPlayer(context, material)
}

export function packAudio(speaker: PackSpeaker, reduced: () => boolean) {
  let enabled = packSoundEnabled()
  let playback: { engine: ReturnType<typeof tearEngine>; player: TearPlayer } | undefined
  let load: AbortController | undefined
  let fadeBell: ReturnType<typeof revealBell> | undefined
  let furthest = 0
  let lastTime: number | undefined
  let needsAnchor = true
  const allowed = () => enabled && !reduced()

  function prepare() {
    const { context, reaching } = speaker
    if (!(context || reaching) || !allowed() || playback || load) return
    const { signal } = (load = new AbortController())
    if (!context) {
      // The output is still on its way. Whoever holds the pack then need not touch it again.
      void reaching?.then(() => {
        if (signal.aborted) return
        load = undefined
        prepare()
      })
      return
    }
    // Start after a frame and its paint, including when the purchase already woke the context.
    requestAnimationFrame(() => {
      setTimeout(() => {
        if (signal.aborted) return
        void loadRecording(context, signal)
          .then((player) => {
            if (player && !signal.aborted)
              playback = {
                player,
                engine: tearEngine(grainCount, Math.floor(Math.random() * 2 ** 32)),
              }
          })
          .catch(() => {})
      })
    })
  }

  function activate() {
    if (!allowed()) return
    speaker.activate(enabled)
    prepare()
  }

  async function hush() {
    try {
      await playback?.player.hush()
    } catch {}
  }

  function silence() {
    load?.abort()
    load = undefined
    needsAnchor = true
    const bell = fadeBell
    fadeBell = undefined
    speaker.rest(Promise.allSettled([hush(), bell?.()]))
  }

  return {
    get enabled() {
      return enabled
    },
    toggle(canPlay: boolean) {
      enabled = !enabled
      savePackSound(enabled)
      if (!enabled) silence()
      else if (canPlay) activate()
    },
    activate,
    prepare,
    silence,
    hush,
    move(progress: number, time: number) {
      const from = furthest
      const previous = lastTime ?? time
      lastTime = time
      furthest = Math.max(furthest, progress)
      try {
        if (!playback || !allowed() || speaker.context?.state !== "running") {
          needsAnchor = true
          return
        }
        const { player, engine } = playback
        if (needsAnchor) {
          // Skip movement that happened while the player was unavailable.
          engine.reseal()
          engine.move(from, previous)
          needsAnchor = false
        }
        player.play(engine.move(progress, time))
      } catch {
        needsAnchor = true
      }
    },
    reseal(progress = 0) {
      furthest = progress
      lastTime = undefined
      needsAnchor = true
    },
    reveal(tier: TierId) {
      try {
        const context = speaker.context
        if (allowed() && context?.state === "running") fadeBell = revealBell(context, tier)
      } catch {}
    },
  }
}

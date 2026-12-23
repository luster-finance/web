import type { TierId } from "../../../gacha/prizes"
import { packSoundEnabled, savePackSound, type PackSpeaker } from "../audio-context"
import {
  decodeReveal,
  fetchReveal,
  type RevealPlayback,
  type RevealPlayer,
} from "../reveal-sound/player"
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
  /** The tear's recording has arrived or failed, so the next file may load. */
  let tearSettled = false
  let tier: TierId | undefined
  let handsOff = true
  let revealLoad: AbortController | undefined
  let file: ArrayBuffer | undefined
  let reveal: { context: AudioContext; player: RevealPlayer } | undefined
  let revealStart: number | undefined
  let sounding: { context: AudioContext; playback: RevealPlayback } | undefined
  let over = false
  let furthest = 0
  let lastTime: number | undefined
  let needsAnchor = true
  const allowed = () => enabled && !reduced()

  function prepare() {
    const context = speaker.context
    if (!context || !allowed() || playback || load) return
    const { signal } = (load = new AbortController())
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
          .finally(() => {
            if (signal.aborted) return
            tearSettled = true
            continueReveal()
          })
      })
    })
  }

  /**
   * Takes the next step towards the sound of the reveal, if nothing is in its way: load it, then play it. The speaker can
   * get its context late or change it, so each step asks for it again, and a changed one starts from the decoding.
   */
  function continueReveal() {
    try {
      const { context } = speaker
      if (!context || !allowed() || !tier || over) return
      if (reveal?.context !== context) {
        // The tear's recording goes first, unless the tear is over and it never started to load.
        if (!tearSettled && (load || revealStart === undefined)) return prepare()
        if (handsOff && !revealLoad) void prepareReveal(tier)
        return
      }
      if (revealStart === undefined || context.state !== "running") return
      if (sounding?.context === context) return
      void sounding?.playback.stop().catch(() => {})
      sounding = undefined
      const playback = reveal.player.play(revealStart)
      if (playback) sounding = { context, playback }
    } catch {}
  }

  async function prepareReveal(drawn: TierId) {
    // It stays set after a failure, so that a file that cannot be read is asked for only once.
    const { signal } = (revealLoad = new AbortController())
    let context: AudioContext | undefined
    try {
      file ??= await fetchReveal(drawn, signal)
      if (!file || signal.aborted) return
      context = speaker.context
      if (context) {
        const player = await decodeReveal(context, file)
        if (signal.aborted) return
        if (speaker.context === context) reveal = { context, player }
      }
    } catch {
      if (signal.aborted || !context || speaker.context === context) return
    }
    revealLoad = undefined
    continueReveal()
  }

  /** Looks for the speaker for as long as the reveal lasts. */
  function follow() {
    if (over) return
    continueReveal()
    setTimeout(follow, 100)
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
    revealLoad?.abort()
    revealLoad = undefined
    needsAnchor = true
    const ending = sounding
    sounding = undefined
    speaker.rest(Promise.allSettled([hush(), ending?.playback.stop()]))
  }

  return {
    get enabled() {
      return enabled
    },
    toggle(canPlay: boolean) {
      enabled = !enabled
      savePackSound(enabled)
      if (!enabled) silence()
      else if (canPlay) {
        activate()
        continueReveal()
      }
    },
    activate,
    prepare,
    silence,
    /** Skip, a failure or the result: nothing starts any more. */
    end() {
      over = true
      silence()
    },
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
    /** The tier is known. Its sound loads once the tear's has, and while no finger moves the pack. */
    expect(drawn: TierId) {
      tier = drawn
      continueReveal()
    },
    still(value: boolean) {
      handsOff = value
      continueReveal()
    },
    /** The reveal began at `origin` on the clock of `performance.now()`. A sound that is late joins it where it is. */
    reveal(origin: number) {
      revealStart = origin
      follow()
    },
    leave() {
      try {
        sounding?.playback.leave()
      } catch {}
    },
  }
}

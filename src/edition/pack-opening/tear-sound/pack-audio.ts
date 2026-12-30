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
  let reveal: RevealPlayer | undefined
  let revealStart: number | undefined
  let sounding: RevealPlayback | undefined
  let over = false
  let furthest = 0
  let lastTime: number | undefined
  let needsAnchor = true
  const allowed = () => enabled && !reduced()
  /** The pack is open, so its tear makes no sound any more. */
  const torn = () => revealStart !== undefined || furthest > 0.999

  function prepare() {
    const { context, reaching } = speaker
    if (!(context || reaching) || !allowed() || playback || load || torn()) return
    const { signal } = (load = new AbortController())
    if (!context) {
      // The output is still on its way. Whoever holds the pack then need not touch it again.
      void reaching?.then(() => {
        if (signal.aborted) return
        load = undefined
        prepare()
        continueReveal()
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
   * get its context late, and loses it to the next opening, so each step asks for it again.
   */
  function continueReveal() {
    try {
      const { context } = speaker
      if (!context) return stopReveal()
      if (!allowed() || !tier || over) return
      if (!reveal) {
        // The tear's recording goes first, unless the tear is over and it never started to load.
        if (!tearSettled && (load || !torn())) return prepare()
        if (handsOff && !revealLoad) void loadReveal(tier)
        return
      }
      if (revealStart !== undefined && !sounding && context.state === "running")
        sounding = reveal.play(revealStart)
    } catch {}
  }

  async function loadReveal(drawn: TierId) {
    // It stays set after a failure, so that a file that cannot be read is asked for only once.
    const { signal } = (revealLoad = new AbortController())
    try {
      file ??= await fetchReveal(drawn, signal)
      const { context } = speaker
      if (!file || signal.aborted) return
      if (context) {
        // Decoding takes the data away, and another start of the sound needs it again.
        const player = await decodeReveal(context, file.slice(0))
        if (signal.aborted) return
        reveal = player
      } else revealLoad = undefined
    } catch {
      return
    }
    continueReveal()
  }

  function stopReveal() {
    void sounding?.stop().catch(() => {})
    sounding = undefined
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
    speaker.rest(Promise.allSettled([hush(), ending?.stop()]))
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
    /** The page moves on to the result: what sounds fades, and nothing starts any more. */
    leave() {
      over = true
      try {
        sounding?.leave()
      } catch {}
    },
  }
}

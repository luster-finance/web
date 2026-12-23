const soundKey = "luster-pack-audio"
let context: AudioContext | undefined
let owner: symbol | undefined
let suspending: Promise<void> | undefined
/** The new context that still plays to no device. */
let silent: AudioContext | undefined
/** Settles once the silent context has a device, or never will. */
let reaching: Promise<void> | undefined
let switchFailed = false
const switchMs = 5000

export function packSoundEnabled() {
  try {
    return localStorage.getItem(soundKey) !== "off"
  } catch {
    return true
  }
}

export function savePackSound(enabled: boolean) {
  try {
    localStorage.setItem(soundKey, enabled ? "on" : "off")
  } catch {}
}

function suspend(audio: AudioContext) {
  try {
    const request = audio.suspend()
    suspending = request
    const settled = () => {
      if (suspending !== request) return
      suspending = undefined
      if (owner) resume(audio)
    }
    void request.then(settled, settled)
  } catch {}
}

function suspendUnowned(audio: AudioContext) {
  try {
    if (!owner && !suspending && audio.state === "running") suspend(audio)
  } catch {}
}

function resume(audio: AudioContext) {
  try {
    // A pending suspend can leave state as running until the audio thread has stopped.
    if (!suspending && audio.state === "running") return
    void audio.resume().then(
      () => suspendUnowned(audio),
      () => {},
    )
  } catch {}
}

type SwitchableAudio = AudioContext & {
  sinkId: string | { type: string }
  setSinkId(id: string): Promise<void>
}
/** Whether a context can start without a device and move to one later. Safari and Firefox cannot. */
export const switchesOutput = () =>
  typeof AudioContext === "function" && "setSinkId" in AudioContext.prototype

/** A context that plays to no device, or nothing where the browser does not make one. Moving a context that does not
 * report itself as such to the default device can count as no change, which would leave it silent. */
function silentContext() {
  let audio: SwitchableAudio | undefined
  try {
    audio = new AudioContext({ sinkId: { type: "none" } } as AudioContextOptions) as SwitchableAudio
    if (typeof audio.sinkId === "object" && audio.sinkId.type === "none") return audio
  } catch {}
  switchFailed = true
  void audio?.close().catch(() => {})
}

async function reachDevice(audio: SwitchableAudio) {
  const late = Promise.withResolvers<never>()
  const timer = setTimeout(late.reject, switchMs)
  const move = async () => audio.setSinkId("")
  try {
    await Promise.race([move(), late.promise])
  } catch {
    context = suspending = undefined
    switchFailed = true
    void audio.close().catch(() => {})
  } finally {
    clearTimeout(timer)
    silent = reaching = undefined
  }
}

/** Opening the audio device holds the page for about 0.25 s in Chrome. A context without a device opens at once,
 * and Chrome then reaches the device in the background. If that fails, the next one opens the device itself. */
function create() {
  try {
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession
    if (session) session.type = "ambient"
  } catch {}
  const switching = !switchFailed && switchesOutput() ? silentContext() : undefined
  const audio = (context = switching ?? new AudioContext())
  // A switch that ends after a suspend starts the context again.
  audio.onstatechange = () => suspendUnowned(audio)
  if (switching) {
    silent = switching
    reaching = reachDevice(switching)
  }
  return audio
}

const allowed = (enabled: boolean) =>
  enabled && !matchMedia("(prefers-reduced-motion: reduce)").matches

/** Opens the device before the purchase, for browsers that would hold the page at the press. */
export function preparePackAudio() {
  try {
    if (!context && allowed(packSoundEnabled())) create()
  } catch {}
}

// The purchase hands its speaker to the opening. An older opening's fade must not suspend a newer one.
export function packSpeaker() {
  const id = Symbol()
  let turn = 0
  return {
    get context() {
      return owner === id && context !== silent ? context : undefined
    },
    /** While this speaker's context has no device yet: settles once `context` may be read again. */
    get reaching() {
      return owner === id ? reaching : undefined
    },
    activate(enabled = packSoundEnabled()) {
      if (!allowed(enabled)) return
      try {
        const audio = context ?? create()
        owner = id
        turn++
        resume(audio)
      } catch {}
    },
    rest(fade?: Promise<unknown>) {
      if (owner !== id || !context) return
      const at = ++turn
      const audio = context
      const stop = () => {
        if (turn !== at || owner !== id) return
        owner = undefined
        suspend(audio)
      }
      if (fade) void fade.then(stop, stop)
      else stop()
    },
  }
}

export type PackSpeaker = ReturnType<typeof packSpeaker>

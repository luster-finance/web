const soundKey = "luster-pack-audio"
let context: AudioContext | undefined
let owner: symbol | undefined
let suspending: Promise<void> | undefined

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

function allowed(enabled: boolean) {
  return enabled && !matchMedia("(prefers-reduced-motion: reduce)").matches
}

/** Creates the context before a press needs it: Chrome holds the page for about 0.25 s to open the audio device. */
export function preparePackAudio(enabled = packSoundEnabled()) {
  try {
    if (context || !allowed(enabled)) return
    try {
      const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession
      if (session) session.type = "ambient"
    } catch {}
    const audio = (context = new AudioContext())
    // After any earlier gesture, Chrome starts a new context by itself a moment later.
    audio.onstatechange = () => suspendUnowned(audio)
    if (owner) resume(audio)
  } catch {}
}

// The purchase hands its speaker to the opening. An older opening's fade must not suspend a newer one.
export function packSpeaker() {
  const id = Symbol()
  let turn = 0
  /** Takes the sound for this purchase. Without a context yet, the preparation starts it. */
  function activate(enabled = packSoundEnabled()) {
    try {
      if (!allowed(enabled)) return
      owner = id
      turn++
      if (context) resume(context)
    } catch {}
  }
  return {
    get context() {
      return owner === id ? context : undefined
    },
    activate,
    /** For the pack itself, which cannot wait for the preparation any longer. */
    start(enabled: boolean) {
      activate(enabled)
      preparePackAudio(enabled)
    },
    rest(fade?: Promise<unknown>) {
      if (owner !== id) return
      const at = ++turn
      const stop = () => {
        if (turn !== at || owner !== id) return
        owner = undefined
        if (context) suspend(context)
      }
      if (fade) void fade.then(stop, stop)
      else stop()
    },
  }
}

export type PackSpeaker = ReturnType<typeof packSpeaker>

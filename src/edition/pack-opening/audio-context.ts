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

function resume(audio: AudioContext) {
  try {
    // A pending suspend can leave state as running until the audio thread has stopped.
    if (!suspending && audio.state === "running") return
    void audio.resume().then(
      () => {
        try {
          if (!owner && !suspending && audio.state === "running") suspend(audio)
        } catch {}
      },
      () => {},
    )
  } catch {}
}

// The purchase hands its speaker to the opening. An older opening's fade must not suspend a newer one.
export function packSpeaker() {
  const id = Symbol()
  let turn = 0
  return {
    get context() {
      return owner === id ? context : undefined
    },
    activate(enabled = packSoundEnabled()) {
      if (!enabled || matchMedia("(prefers-reduced-motion: reduce)").matches) return
      try {
        if (!context) {
          try {
            const session = (navigator as Navigator & { audioSession?: { type: string } })
              .audioSession
            if (session) session.type = "ambient"
          } catch {}
          context = new AudioContext()
        }
        owner = id
        turn++
        resume(context)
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

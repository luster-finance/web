// One page to compare the tear sounds: today's, A and B, on the pack of the product. No wallet, nothing is sent.
import { playOpening } from "../../../src/edition/pack-opening/opening"
import { h } from "../../../src/ui"
import type { Material } from "./material"
import { packAudio, type Speaker } from "./pack-audio"

import "./page.css"

const pause = () => new Promise<void>((resolve) => setTimeout(resolve))

/** Runs the preparation one short step at a time, so that the pack keeps its frames. */
async function inSteps({ material, steps }: { material: Material; steps: Iterable<void> }) {
  const iterator = steps[Symbol.iterator]()
  for (;;) {
    const start = performance.now()
    const { done } = iterator.next()
    globalThis.tearSoundLog?.push({ prepared: performance.now() - start })
    if (done) return material
    await pause()
  }
}

const sounds = {
  now: { name: "今の音", load: null },
  a: {
    name: "A",
    async load({ sampleRate }: AudioContext) {
      const { synthesized } = await import("./synthesized")
      return inSteps(synthesized(sampleRate))
    },
  },
  b: {
    name: "B",
    async load(context: AudioContext) {
      const { recorded } = await import("./recorded")
      const response = await fetch(new URL("./recorded.m4a", import.meta.url))
      const audio = await context.decodeAudioData(await response.arrayBuffer())
      return inSteps(recorded(audio.getChannelData(0), audio.sampleRate))
    },
  },
}
type SoundName = keyof typeof sounds
const names = Object.keys(sounds) as SoundName[]

function chosen(): SoundName {
  const name = new URLSearchParams(location.search).get("sound")
  return names.find((key) => key === name) ?? "now"
}

export function startTearSound() {
  const materials: Partial<Record<SoundName, Promise<Material>>> = {}
  let current = chosen()
  let speaker: Speaker
  let opening: AbortController | undefined
  let openings = 0

  function load(name: SoundName) {
    const sound = sounds[name]
    if (!sound.load) return null
    return () => {
      materials[name] ??= sound.load(speaker.context).catch((error: unknown) => {
        delete materials[name]
        throw error
      })
      return materials[name]
    }
  }

  const buttons = names.map((name) =>
    h(
      "button",
      {
        type: "button",
        className: "pill ghost",
        onclick() {
          current = name
          const url = new URL(location.href)
          url.searchParams.set("sound", name)
          history.replaceState(history.state, "", url)
          opening?.abort()
          void open()
        },
      },
      sounds[name].name,
    ),
  )
  const choice = h(
    "div",
    { className: "tear-choice", role: "group", ariaLabel: "剥がす音" },
    buttons,
  )

  async function open() {
    opening = new AbortController()
    const { signal } = opening
    names.forEach((name, i) => buttons[i].setAttribute("aria-pressed", String(name === current)))
    const audio = packAudio(speaker, load(current), Math.floor(Math.random() * 2 ** 32))
    audio.activate()
    const image = h("img", { src: "/images/coins/laureate-320.webp", alt: "" })
    const card = { content: h("div", {}, image), title: null }
    const opened = playOpening(
      `tear-sound-${++openings}`,
      Promise.resolve({ tier: "rare", renderCard: () => card }),
      () => undefined,
      signal,
      () => !signal.aborted,
      audio,
    )
    const dialog = document.querySelector<HTMLDialogElement>("dialog.pack-opening")!
    dialog.append(choice)
    // A touch may start the audio only once it ends.
    dialog.querySelector(".hit")!.addEventListener("pointerup", () => {
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) audio.activate()
    })
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) audio.prepare()
    await opened
    if (!signal.aborted) void open()
  }

  const start = h(
    "button",
    {
      type: "button",
      className: "btn btn-primary",
      onclick() {
        const { audioSession } = navigator as Navigator & { audioSession?: { type: string } }
        if (audioSession) audioSession.type = "ambient"
        speaker = { context: new AudioContext(), turn: 0 }
        stage.replaceChildren()
        void open()
      },
    },
    "はじめる",
  )
  // Stays behind the packs, so that the page under it is never seen between two of them.
  const stage = h(
    "dialog",
    {
      className: "tear-stage",
      ariaLabel: "剥がす音の聞き比べ",
      oncancel: (event: Event) => event.preventDefault(),
    },
    start,
    h("p", {}, "iPhoneは消音スイッチを切ってください"),
  )
  document.body.append(stage)
  stage.showModal()
}

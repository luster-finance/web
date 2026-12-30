export const clamp = (n: number, min = 0, max = 1) => Math.min(max, Math.max(min, n))
export const outCubic = (t: number) => 1 - (1 - t) ** 3
export const spring = (t: number) => 1 - Math.exp(-7.5 * t) * Math.cos(10.5 * t)
export const outBack = (t: number) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2
export const autoTear = (t: number) =>
  t < 0.28 ? 0.18 * outCubic(t / 0.28) : 0.18 + 0.82 * clamp((t - 0.38) / 0.62) ** 2

export function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    const timer = window.setTimeout(finish, ms)
    if (signal.aborted) finish()
    else signal.addEventListener("abort", finish, { once: true })
  })
}

export async function animate(
  element: HTMLElement,
  frames: Keyframe[],
  options: KeyframeAnimationOptions,
  signal: AbortSignal,
) {
  if (signal.aborted) return
  const animation = element.animate(frames, { fill: "forwards", ...options })
  const cancel = () => animation.cancel()
  signal.addEventListener("abort", cancel, { once: true })
  try {
    await animation.finished
    animation.commitStyles()
  } catch {
    // Navigation, motion preferences or another animation can supersede this animation.
  } finally {
    animation.cancel()
    signal.removeEventListener("abort", cancel)
  }
}

export function tween(ms: number, update: (t: number) => void, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const start = performance.now()
    let frame: number
    function finish() {
      cancelAnimationFrame(frame)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    function step(now: number) {
      const t = clamp((now - start) / ms)
      update(t)
      if (t === 1 || signal.aborted) finish()
      else frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    signal.addEventListener("abort", finish, { once: true })
  })
}

export function particles(canvas: HTMLCanvasElement, signal: AbortSignal) {
  const gold = ["#fff4d6", "#f3e3b5", "#e9c877", "#d2a94f"]
  let ctx: CanvasRenderingContext2D | null = null
  let frame = 0
  let width = 0
  let height = 0
  let previous = 0
  let active: {
    x: number
    y: number
    vx: number
    vy: number
    age: number
    life: number
    color: string
    size: number
  }[] = []

  function clear() {
    active = []
    cancelAnimationFrame(frame)
    frame = 0
    ctx?.clearRect(0, 0, width, height)
  }
  function step(now: number) {
    const dt = clamp(now - previous, 0, 50)
    previous = now
    if (!ctx) return
    const context = ctx
    context.clearRect(0, 0, width, height)
    active = active.filter((p) => {
      p.age += dt
      if (p.age >= p.life) return false
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.vy += 0.00015 * dt
      context.fillStyle = p.color
      context.globalAlpha = (1 - p.age / p.life) ** 1.5
      context.fillRect(p.x, p.y, p.size * 1.8, p.size)
      return true
    })
    context.globalAlpha = 1
    frame = active.length ? requestAnimationFrame(step) : 0
  }
  signal.addEventListener("abort", clear, { once: true })
  return {
    clear,
    resize(w: number, h: number) {
      clear()
      ctx = null
      width = w
      height = h
    },
    emit(x: number, y: number, count: number) {
      if (signal.aborted || !width || !height) return
      if (!ctx) {
        const scale = Math.min(devicePixelRatio || 1, 2)
        canvas.width = Math.round(width * scale)
        canvas.height = Math.round(height * scale)
        ctx = canvas.getContext("2d")
        ctx?.setTransform(scale, 0, 0, scale, 0, 0)
      }
      if (!ctx) return
      for (let i = 0; i < count; i++) {
        const angle = Math.random() * Math.PI * 2
        const speed = 0.1 * (0.25 + Math.random())
        active.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 0.055,
          age: 0,
          life: 250 + Math.random() * 220,
          size: 1 + Math.random() * 1.7,
          color: gold[Math.floor(Math.random() * gold.length)]!,
        })
      }
      if (!frame) {
        previous = performance.now()
        frame = requestAnimationFrame(step)
      }
    },
  }
}

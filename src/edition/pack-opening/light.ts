// Paints the parts of a reveal that are drawn once and then only moved: rays, the rainbow rim, coins and glints.

type Paint = (context: CanvasRenderingContext2D, size: number) => void
/** RGB */
type Tone = readonly [number, number, number]
const silver: Tone = [226, 231, 239]
const gold: Tone = [255, 226, 150]
const pale: Tone = [255, 246, 222]
const rgba = ([r, g, b]: Tone, alpha: number) => `rgba(${r},${g},${b},${alpha})`

export function paint(canvas: HTMLCanvasElement, size: number, draw: Paint) {
  canvas.width = canvas.height = size
  const context = canvas.getContext("2d")
  if (context) draw(context, size)
  return canvas
}

/** `count` beams from the middle, each `width` of its share of the circle. */
export function rays(bright: boolean, count: number, width: number): Paint {
  return (context, size) => {
    const middle = size / 2
    const color = bright ? gold : silver
    // A beam has faded out where it ends, however short it is.
    const fading = (reach: number) => {
      const tone = context.createRadialGradient(middle, middle, 0, middle, middle, reach)
      tone.addColorStop(0, rgba(pale, 0.9))
      tone.addColorStop(0.32, rgba(color, 0.6))
      tone.addColorStop(0.7, rgba(color, 0.18))
      tone.addColorStop(1, rgba(color, 0))
      return tone
    }
    const share = (Math.PI * 2) / count
    for (let i = 0; i < count; i++) {
      // Long and short beams take turns. Layers of narrowing beams give each a soft edge.
      const half = (share * width * (i % 2 ? 0.6 : 1)) / 2
      const reach = middle * (i % 3 === 1 ? 0.8 : 1)
      context.fillStyle = fading(reach)
      for (const part of [1, 0.75, 0.5, 0.28]) {
        context.globalAlpha = 0.34
        context.beginPath()
        context.moveTo(middle, middle)
        context.arc(middle, middle, reach, i * share - half * part, i * share + half * part)
        context.fill()
      }
    }
  }
}

/** The light of a Grail breaks into colours at its rim, and nowhere else. */
export const prism: Paint = (context, size) => {
  const middle = size / 2
  const radius = size * 0.4
  const step = Math.PI / 90
  for (let i = 0; i < 180; i++) {
    context.strokeStyle = `hsl(${(i * 6) % 360} 72% 78%)`
    context.lineWidth = size * 0.16
    context.beginPath()
    context.arc(middle, middle, radius, i * step, (i + 1.5) * step)
    context.stroke()
  }
  const rim = context.createRadialGradient(middle, middle, size * 0.37, middle, middle, size * 0.45)
  rim.addColorStop(0, "rgba(0,0,0,0)")
  rim.addColorStop(0.35, "rgba(0,0,0,.6)")
  rim.addColorStop(0.5, "rgba(0,0,0,.25)")
  rim.addColorStop(1, "rgba(0,0,0,0)")
  context.globalCompositeOperation = "destination-in"
  context.fillStyle = rim
  context.fillRect(0, 0, size, size)
}

/** A plain disc with a raised edge. `lit` is the side that catches the light. */
export const disc =
  (lit: boolean): Paint =>
  (context, size) => {
    const middle = size / 2
    const circle = (radius: number, fill: string | CanvasGradient) => {
      context.fillStyle = fill
      context.beginPath()
      context.arc(middle, middle, middle * radius, 0, Math.PI * 2)
      context.fill()
    }
    const across = (stops: string[]) => {
      const tone = context.createLinearGradient(0, 0, size, size)
      for (const [i, stop] of stops.entries()) tone.addColorStop(i / (stops.length - 1), stop)
      return tone
    }
    circle(
      0.98,
      across(lit ? ["#fffdf2", "#f3cf72", "#b07f2c"] : ["#fff0c4", "#c4933c", "#8f6a26"]),
    )
    circle(
      0.82,
      across(lit ? ["#b98a38", "#f0cd78", "#fffbe8"] : ["#8f6a26", "#d2a94f", "#ffe9ae"]),
    )
    circle(
      0.75,
      across(lit ? ["#fff6d0", "#f6d27a", "#d9a848"] : ["#e2b95c", "#c4933c", "#a97c31"]),
    )
  }

export const glint: Paint = (context, size) => {
  const middle = size / 2
  const glow = context.createRadialGradient(middle, middle, 0, middle, middle, middle)
  glow.addColorStop(0, "rgba(255,255,255,.9)")
  glow.addColorStop(0.18, "rgba(255,244,214,.35)")
  glow.addColorStop(1, "rgba(255,244,214,0)")
  context.fillStyle = glow
  context.fillRect(0, 0, size, size)
  context.fillStyle = "#fff"
  context.beginPath()
  for (let point = 0; point < 8; point++) {
    const distance = middle * (point % 2 ? 0.1 : 1)
    const angle = (point * Math.PI) / 4
    context.lineTo(middle + Math.cos(angle) * distance, middle + Math.sin(angle) * distance)
  }
  context.fill()
}

import { percent, prizeOf } from "../gacha/prizes.ts"
// Views the draw and the lists of draws share: recent pulls, a finished draw in a list, and the frame of a result.
// Tiers and values are demo data (src/gacha/prizes.ts) and every value on screen says so.
import { displayYen as yen } from "../i18n/browser"
import { asset, coinDisplayName, imagePath } from "../inventory/v3.ts"
import { ago, h } from "../ui.ts"
import { tierLabel } from "../v3/view.ts"
import { openSheet } from "./sheet"

// Loads at once: the box keeps its size and a placeholder until the image arrives, so nothing beside it moves.
export const thumb = (serial: number, size = 40) =>
  h("img", {
    className: "thumb pending",
    onload: (event: Event) => (event.currentTarget as HTMLImageElement).classList.remove("pending"),
    src: `/images/coins/${asset(serial).design}-320.webp`,
    alt: "",
    width: size,
    height: size,
  })

export interface RecentDraw {
  signature: string
  serial: number
  blockTime: number | null
}
/** One item of the recent-pulls ticker. It opens its coin. */
export function pullItem(
  draw: RecentDraw,
  open: (serial: number, opener: HTMLButtonElement) => void,
) {
  const now = Date.now()
  const coin = asset(draw.serial),
    prize = prizeOf(draw.serial),
    name = coinDisplayName(coin),
    price = yen(prize.valueJpy),
    jpy = String(prize.valueJpy)
  return h(
    "li",
    { dataset: { signature: draw.signature } },
    h(
      "button",
      {
        type: "button",
        className: "pull",
        onclick(this: HTMLButtonElement) {
          open(draw.serial, this)
        },
      },
      thumb(draw.serial, 36),
      h(
        "span",
        { className: "pull-text", dataset: { name } },
        h("b", {}, name),
        h(
          "small",
          {},
          tierLabel(prize.tier, prize.tierName),
          draw.blockTime ? " " + ago(now - draw.blockTime * 1000) : "",
        ),
      ),
      h(
        "span",
        { className: "pull-price" },
        h("span", { className: "pull-value", dataset: { jpy } }, price),
        h("span", { ariaHidden: "true", dataset: { jpy } }, price),
      ),
    ),
  )
}

export type ResultCard = {
  name: string
  title: HTMLHeadingElement
  content: HTMLElement
  actions?: HTMLElement
  onOpen?: () => void
}

export function drawResultFrame(
  name: string,
  serial: number,
  body: (Node | string)[],
  actions?: HTMLElement,
): ResultCard {
  const coin = asset(serial)
  return {
    name,
    title: h("h2", {}, name),
    content: h(
      "section",
      {
        className: "result-card",
        ariaLabel: "Draw result",
        dataset: { tier: prizeOf(serial).tier },
      },
      h(
        "div",
        { className: "result-img" },
        h("img", {
          src: imagePath(coin.image),
          alt: `${name}, illustrative photo of a fictional coin`,
          width: 320,
          height: 320,
        }),
      ),
      body,
    ),
    actions,
  }
}

export function resultPrize(serial: number, poolBefore?: number | null) {
  const prize = prizeOf(serial)
  return [
    h(
      "p",
      { className: "result-tier" },
      tierLabel(prize.tier, prize.tierName),
      poolBefore ? h("span", { className: "result-odds" }, "1/" + poolBefore) : "",
    ),
    h(
      "p",
      { className: "prize-value" },
      h(
        "span",
        {},
        h("b", { dataset: { jpy: String(prize.valueJpy) } }, yen(prize.valueJpy)),
        " demo value",
        poolBefore ? " ·" : "",
      ),
      ...(poolBefore
        ? [" ", h("span", {}, `1 of ${poolBefore}, a ${percent(1 / poolBefore)} chance`)]
        : []),
    ),
  ]
}

/** One finished draw in a list. Its name opens the result, if it has one. */
export function pullRow({
  title,
  image,
  summary,
  open,
  meta = [],
}: {
  title: string
  image: HTMLElement
  summary: (Node | string)[]
  open?: (opener: HTMLButtonElement) => void
  meta?: (Node | string)[]
}) {
  return h(
    "li",
    {},
    image,
    h(
      "span",
      { className: "grow" },
      open
        ? h(
            "button",
            {
              type: "button",
              className: "link-button",
              onclick(this: HTMLButtonElement) {
                open(this)
              },
            },
            title,
          )
        : h("span", {}, title),
      h("br"),
      summary,
    ),
    meta,
  )
}

export function openResultSheet(
  { name, title, content, actions, onOpen }: ResultCard,
  options: {
    opener?: HTMLElement | null
    onClose?: () => void
    entrance?: "media"
    fullHeight?: boolean
  } = {},
) {
  const sheet = openSheet(name, content, { ...options, title, actions })
  onOpen?.()
  return sheet
}

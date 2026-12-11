import { type asset, coinDisplayName } from "../inventory/v3"

type Coin = Pick<ReturnType<typeof asset>, "design" | "image" | "mint" | "designName">

export function coinPhotoProps(coin: Coin) {
  const src = `/inventory/v3/images/${coin.image}`
  return {
    width: 600,
    height: 600,
    sizes: "(max-width: 767px) 240px, 360px",
    srcSet: `/images/coins/${coin.design}-320.webp 320w, ${src} 600w`,
    src,
    alt: `${coinDisplayName(coin)}, illustrative photo of a fictional coin`,
  }
}

export function revealCoinPhoto(frame: HTMLElement, image: HTMLImageElement) {
  frame.dataset.photo = "pending"
  void image.decode().then(
    () => {
      frame.dataset.photo = "ready"
    },
    () => {
      frame.dataset.photo = "failed"
    },
  )
}

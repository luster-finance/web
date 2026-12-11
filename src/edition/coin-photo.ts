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

export function revealCoinPhoto(image: HTMLImageElement) {
  const decoded = image.decode()
  // Only animate images that have yet to arrive. A late helper must leave a visible photo alone.
  if (!image.complete && !image.naturalWidth) image.dataset.photo = "pending"
  void decoded.then(
    () => {
      image.dataset.photo = "ready"
    },
    () => {
      image.dataset.photo = "failed"
    },
  )
}

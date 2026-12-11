import { revealCoinPhoto } from "./coin-photo"

const photo = document.querySelector<HTMLImageElement>("#coin-page .coin-photo img")
if (photo) revealCoinPhoto(photo)

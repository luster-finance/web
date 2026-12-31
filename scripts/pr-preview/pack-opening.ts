import { packCondition } from "./pack-conditions"

type Opening = typeof import("../../src/edition/pack-opening/opening")

const scenario = packCondition(new URLSearchParams(location.search).get("review"))
// Only the preview can leave this import pending. The app's own deadline still runs.
const opening = await (scenario && "stall" in scenario
  ? new Promise<Opening>(() => {})
  : import("../../src/edition/pack-opening/opening"))

export const playOpening = opening.playOpening

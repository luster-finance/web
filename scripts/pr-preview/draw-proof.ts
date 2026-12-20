import {
  drawResultFrame,
  openResultSheet,
  pullRow,
  resultCard,
  resultPrize,
  thumb,
} from "../../src/edition/machine"
import { openSheet, type Sheet } from "../../src/edition/sheet"
import { display, setText } from "../../src/i18n/browser"
import { message } from "../../src/i18n/messages"
import { asset, coinDisplayName, PACK_NAME } from "../../src/inventory/v3"
import { h, short, timeElement } from "../../src/ui"

import "./draw-proof.css"

type ProofView = "recorded" | "recording" | "mismatch" | "unavailable"
type Scenario =
  | { kind: "proof"; view: ProofView; status: string }
  | { kind: "held" | "legacy-held" | "refundable" | "refunded" | "legacy"; status: string }

const scenarios = {
  proof: { kind: "proof", view: "recorded", status: "Recorded" },
  "proof-recording": { kind: "proof", view: "recording", status: "Recording" },
  "proof-mismatch": { kind: "proof", view: "mismatch", status: "Mismatch" },
  "proof-unavailable": { kind: "proof", view: "unavailable", status: "Proof unavailable" },
  held: { kind: "held", status: "Pending" },
  refundable: { kind: "refundable", status: "Refund available" },
  refunded: { kind: "refunded", status: "Refunded" },
  orao: { kind: "legacy", status: "Recorded" },
  "held-orao-fixed": { kind: "legacy-held", status: "Pending" },
} satisfies Record<string, Scenario>
type Mode = keyof typeof scenarios

const sampleLabel = "Draw review · Sample data"
const serial = 1
const coinName = coinDisplayName(asset(serial))
const payment = "12 USDC"
const refundableFrom = Date.parse("2027-01-14T12:00:00Z") / 1000
const request = "sample-purchase-0001"
const settlement = "sample-settlement-0001"
const refund = "sample-refund-0001"

const proofSample = {
  drawNumber: 42,
  owner: "sample-buyer",
  input: "sample-vrf-input-000000000000000000000001",
  publicKey: "sample-public-key-000000000000000000000002",
  proof: "sample-proof-00000000000000000000000000003",
  output: "sample-output-000000000000000000000000004",
  stockAtPurchase: 32,
}

type Reference = (id: string, label?: string) => HTMLAnchorElement

function copyButton(value: string, label: string, accessibleLabel = label) {
  const button = h(
    "button",
    {
      className: "link-button proof-copy",
      type: "button",
      ariaLabel: accessibleLabel,
      onclick: async () => {
        try {
          await navigator.clipboard.writeText(value)
          setText(button, "Copied")
        } catch {
          setText(button, "Copy unavailable")
        }
      },
    },
    label,
  )
  return button
}

function proofDisclosure(view: ProofView, reference: Reference) {
  const recorded = view === "recorded" || view === "mismatch"
  const output =
    view === "mismatch" ? "sample-output-different-000000000000000006" : proofSample.output
  const long = (label: string, value: string, invalid = false) =>
    h(
      "div",
      { tabIndex: invalid ? -1 : null, ariaInvalid: invalid || null },
      h("dt", {}, label),
      h(
        "dd",
        {},
        h("code", { title: value }, short(value)),
        copyButton(value, "Copy", `Copy ${label}`),
      ),
    )
  const row = (label: string, value: Node | string) =>
    h("div", {}, h("dt", {}, label), h("dd", {}, value))
  const values =
    view === "unavailable"
      ? null
      : {
          sample: true,
          ...proofSample,
          output,
          commit: recorded ? settlement : null,
          request,
          transfer: recorded ? settlement : null,
        }
  return h(
    "details",
    { className: "proof" },
    h("summary", {}, "draw.proof"),
    values
      ? [
          h(
            "dl",
            { className: "facts proof-facts" },
            long("VRF input", values.input),
            long("VRF public key", values.publicKey),
            long("VRF proof", values.proof),
            long("VRF output", values.output, view === "mismatch"),
            row("Stock at purchase", `${values.stockAtPurchase} coins at purchase`),
            row("Commit", recorded ? reference(settlement) : "Recording"),
            row("draw.request", reference(request)),
            row("draw.transfer", recorded ? reference(settlement) : "Awaiting receipt"),
          ),
          h(
            "div",
            { className: "proof-tools" },
            reference(request, "Purchase transaction"),
            copyButton(JSON.stringify(values, null, 2), "Copy proof (JSON)"),
          ),
        ]
      : h("p", {}, "Proof unavailable"),
  )
}

function check(tone: "ok" | "pending" | "bad", label: string, action?: HTMLElement) {
  const icons = { ok: "✓", pending: "…", bad: "✗" }
  return h(
    "li",
    { className: tone },
    h("span", { ariaHidden: "true" }, icons[tone]),
    h("span", {}, label),
    action,
  )
}

function proofBody(view: ProofView, retry: () => void, reference: Reference) {
  const disclosure = proofDisclosure(view, reference)
  const showMismatch = () => {
    disclosure.open = true
    disclosure.querySelector<HTMLElement>("[aria-invalid=true]")?.focus()
  }
  const recalculated = `Selection recomputed from VRF: #${proofSample.drawNumber}`
  const recalculation = {
    recorded: check("ok", recalculated),
    recording: check("ok", recalculated),
    mismatch: check(
      "bad",
      "Recomputed selection does not match",
      h(
        "button",
        { className: "link-button", type: "button", onclick: showMismatch },
        "Show mismatch",
      ),
    ),
    unavailable: check(
      "pending",
      "Proof unavailable",
      h("button", { className: "link-button", type: "button", onclick: retry }, "draw.retry"),
    ),
  }
  const recorded = view === "recorded" || view === "mismatch"
  return [
    h(
      "ul",
      { className: "checks", ariaLabel: "Draw checks" },
      recalculation[view],
      recorded
        ? check("ok", "Recorded on Solana")
        : check(
            "pending",
            view === "recording" ? "Recording on Solana" : "Solana record unavailable",
          ),
      recorded
        ? check("ok", `Owner is your wallet ${short(proofSample.owner)}`)
        : check("pending", view === "recording" ? "Awaiting receipt" : "Receipt unavailable"),
    ),
    disclosure,
  ]
}

function previewRoute(path: string, mode: Mode) {
  const query = new URLSearchParams({ review: mode, lang: document.documentElement.lang })
  return `${path}?${query}`
}

function refundDate() {
  const [before, after] = message("draw.refundDate", display().locale).split("{date}")
  return h("p", { className: "proof-date" }, before, timeElement(refundableFrom), after)
}

function drawCard(
  state: Scenario,
  actions: HTMLElement,
  reference: Reference,
  retry: () => void,
  refundDraw: () => void,
) {
  const marker = h("p", { className: "proof-sample" }, sampleLabel)
  const wait = () =>
    h(
      "button",
      { className: "btn btn-secondary proof-wait", type: "button", disabled: true },
      "Waiting for the result to be published",
    )
  const card = (() => {
    switch (state.kind) {
      case "legacy": {
        const card = resultCard(
          {
            serial,
            asset: "sample-legacy-asset",
            owner: "sample-legacy-buyer",
            replayed: serial,
            receipt: "sample-legacy-receipt",
            randomness: "sample-legacy-randomness",
            sequence: 0,
            requestSig: request,
            settleSig: settlement,
            ownerOk: true,
            replayOk: true,
          },
          null,
          null,
          undefined,
          {
            address: (id) => h("code", {}, id),
            transaction: (id) => reference(id),
          },
        )
        card.content.insertBefore(marker, card.content.children[1])
        return { ...card, actions }
      }
      case "proof":
        return drawResultFrame(
          coinName,
          serial,
          [marker, ...resultPrize(serial), ...proofBody(state.view, retry, reference)],
          actions,
        )
      case "held":
        return drawResultFrame(PACK_NAME, null, [marker, wait(), refundDate()], actions)
      case "legacy-held":
        return drawResultFrame(PACK_NAME, null, [marker, wait()], actions)
      case "refundable":
        return drawResultFrame(
          PACK_NAME,
          null,
          [
            marker,
            h(
              "button",
              { className: "btn btn-primary", type: "button", onclick: refundDraw },
              `Refund ${payment}`,
            ),
          ],
          actions,
        )
      case "refunded":
        return drawResultFrame(
          PACK_NAME,
          null,
          [
            marker,
            h("p", { className: "proof-refunded" }, `${payment} refunded`),
            reference(refund, "Refund transaction"),
          ],
          actions,
        )
    }
  })()
  card.content.classList.add("proof-review")
  return card
}

export function mountProofReview(
  source: "gacha" | "profile",
  root: HTMLElement,
  signal: AbortSignal,
) {
  const requested = new URLSearchParams(location.search).get("review")
  if (!requested || !Object.hasOwn(scenarios, requested)) return false
  let mode = requested as Mode
  let sheet: Sheet | undefined
  let transactionSheet: Sheet | undefined
  const reference: Reference = (id, label = "Sample transaction") =>
    h(
      "a",
      {
        className: "ext",
        href: "#" + id,
        onclick: (event: MouseEvent) => {
          event.preventDefault()
          transactionSheet = openSheet("Sample transaction", h("code", {}, id), {
            title: "Sample transaction",
            opener: event.currentTarget as HTMLElement,
          })
        },
      },
      label,
    )
  const close = () => sheet?.close()
  const profileLink = h("a", { className: "btn btn-secondary" }, "Your coins")
  const actions = h(
    "div",
    {},
    h("button", { className: "btn btn-primary", type: "button", onclick: close }, "Done"),
    profileLink,
  )

  function currentCard() {
    profileLink.href = previewRoute("/profile", mode)
    return drawCard(
      scenarios[mode],
      actions,
      reference,
      () => update("proof"),
      () => update("refunded"),
    )
  }

  function show() {
    if (sheet?.isOpen) return
    const openedMode = mode
    sheet = openResultSheet(currentCard(), {
      onClose: () => {
        if (signal.aborted || source !== "profile" || openedMode === mode) return
        renderEntry()
        root.querySelector("button")?.focus({ preventScroll: true })
      },
    })
  }

  function update(next: Mode) {
    mode = next
    if (!sheet?.isOpen) return
    const card = currentCard()
    sheet.body.replaceChildren(card.content)
    sheet.dialog.querySelector("h2")?.replaceWith(card.title)
    card.content.tabIndex = -1
    card.content.focus({ preventScroll: true })
  }

  function renderEntry() {
    if (source === "gacha") {
      root.replaceChildren(
        h(
          "button",
          { className: "btn btn-primary btn-draw", type: "button", onclick: show },
          "View draw details",
        ),
      )
      return
    }
    const state = scenarios[mode]
    const useCoin =
      state.kind === "legacy" || (state.kind === "proof" && state.view !== "recording")
    const image = useCoin
      ? thumb(serial)
      : h("img", {
          className: "thumb proof-pack-thumb",
          src: "/gacha/pack.webp",
          alt: "",
          width: 40,
          height: 40,
        })
    const tx =
      state.kind === "refunded"
        ? reference(refund, "Refund transaction")
        : state.kind === "legacy" || (state.kind === "proof" && state.view === "recorded")
          ? reference(settlement, "Settlement transaction")
          : reference(request, "Purchase transaction")
    root.replaceChildren(
      h("p", { className: "proof-sample" }, sampleLabel),
      h(
        "ul",
        { className: "rows" },
        pullRow(
          useCoin ? coinName : PACK_NAME,
          image,
          [h("small", {}, state.status)],
          show,
          [tx],
          "View draw details",
        ),
      ),
    )
  }

  renderEntry()
  if (source === "gacha") show()
  document.addEventListener(
    "luster-display",
    () => sheet?.body.querySelector(".proof-date")?.replaceWith(refundDate()),
    { signal },
  )
  signal.addEventListener(
    "abort",
    () => {
      transactionSheet?.close()
      close()
    },
    { once: true },
  )
  return true
}

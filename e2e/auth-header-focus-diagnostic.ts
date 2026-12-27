import type { Page } from "@playwright/test"

function installFocusObserver() {
  const ids = new WeakMap<Element, number>()
  let nextId = 0
  function describe(element: EventTarget | null) {
    if (!(element instanceof Element)) return null
    if (!ids.has(element)) ids.set(element, ++nextId)
    return {
      node: ids.get(element),
      tag: element.tagName,
      id: element.id || null,
      classes: element.getAttribute("class")?.slice(0, 80),
      label: element.getAttribute("aria-label")?.slice(0, 80),
      connected: element.isConnected,
    }
  }
  const events: object[] = []
  let dropped = 0
  const panelSelector = "#site-menu-panel"
  const copySelector = panelSelector + " .copy-button[role=menuitem]"
  const accountSelector = ".account-trigger"
  const closeSelector = "dialog"
  let initialCopy: Element | null = null
  let keyboardReopen = false
  let reopenPanel: Element | null = null
  function record(stage: string, detail: object = {}, inspectStyle = false) {
    if (events.length >= 128) {
      dropped++
      return
    }
    const panel = document.querySelector(panelSelector)
    const copy = document.querySelector(copySelector)
    const modal = document.querySelector("dialog:modal")
    const dialogs = [...document.querySelectorAll(closeSelector)]
    events.push({
      stage,
      time: performance.now(),
      detail,
      active: describe(document.activeElement),
      account: describe(document.querySelector(accountSelector)),
      copy: describe(copy),
      originalCopy: describe(initialCopy),
      sameCopy: !!copy && copy === initialCopy,
      panel: describe(panel),
      menuOpen: panel?.hasAttribute("data-open") ?? null,
      menuInert: panel?.hasAttribute("inert") ?? null,
      display: panel && inspectStyle ? getComputedStyle(panel).display : null,
      modal: describe(modal),
      dialogs: dialogs.map((dialog) => ({
        ...describe(dialog),
        open: dialog.open,
        closing: dialog.hasAttribute("data-closing"),
        display: inspectStyle ? getComputedStyle(dialog).display : null,
      })),
    })
  }
  Object.assign(window, {
    authFocusDiagnostic: () => {
      record("final", {}, true)
      return { events, dropped }
    },
  })
  const watched = (element: EventTarget | null) =>
    element instanceof Element &&
    !!element.closest(panelSelector + "," + accountSelector + ",dialog")
  for (const type of [
    "focusin",
    "focusout",
    "keydown",
    "click",
    "transitionrun",
    "transitionend",
    "transitioncancel",
    "close",
    "cancel",
  ]) {
    document.addEventListener(
      type,
      (event) => {
        if (
          type.startsWith("transition") &&
          !(event.target instanceof Element && event.target.matches(panelSelector + ",dialog"))
        )
          return
        if (!watched(event.target) && !["focusin", "focusout"].includes(type)) return
        if (event instanceof KeyboardEvent && !["Escape", "Enter", "ArrowDown"].includes(event.key))
          return
        if (
          event instanceof KeyboardEvent &&
          event.key === "Escape" &&
          document.querySelector("dialog:modal")
        ) {
          initialCopy ??= document.querySelector(copySelector)
        }
        if (
          event instanceof KeyboardEvent &&
          event.key === "Enter" &&
          event.target instanceof Element &&
          event.target.matches(accountSelector)
        ) {
          keyboardReopen = true
        }
        record(
          type,
          {
            target: describe(event.target),
            related: event instanceof FocusEvent ? describe(event.relatedTarget) : undefined,
            key: event instanceof KeyboardEvent ? event.key : undefined,
            property: event instanceof TransitionEvent ? event.propertyName : undefined,
            trusted: event.isTrusted,
          },
          type === "transitionend" || type === "transitioncancel",
        )
      },
      { capture: true },
    )
  }
  new MutationObserver((mutations) => {
    const panel = document.querySelector(panelSelector)
    const relevant = mutations.filter(({ type, target, addedNodes, removedNodes }) => {
      if (type === "attributes")
        return (
          target instanceof Element && target.matches(panelSelector + ",dialog," + accountSelector)
        )
      return [...addedNodes, ...removedNodes].some(
        (node) =>
          node instanceof Element &&
          (node.matches("dialog,.account-trigger,.copy-button") ||
            !!node.querySelector("dialog,.account-trigger,.copy-button")),
      )
    })
    if (relevant.length)
      record(
        "mutation",
        relevant
          .slice(0, 8)
          .map(({ type, target, attributeName, oldValue, addedNodes, removedNodes }) => ({
            type,
            attributeName,
            oldValue,
            target: describe(target),
            added: [...addedNodes]
              .filter((node) => node instanceof Element)
              .slice(0, 4)
              .map(describe),
            removed: [...removedNodes]
              .filter((node) => node instanceof Element)
              .slice(0, 4)
              .map(describe),
          })),
      )
    if (keyboardReopen && panel?.hasAttribute("data-open") && !reopenPanel) {
      reopenPanel = panel
      record("keyboard menu opened")
      requestAnimationFrame(() => {
        record("keyboard frame 1", {}, true)
        requestAnimationFrame(() => {
          record("keyboard frame 2", {}, true)
          setTimeout(() => record("after keyboard frame 2", {}, true), 0)
        })
      })
    }
  }).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: ["data-open", "inert", "open", "data-closing", "aria-expanded"],
  })
  // Avoid forcing a style recalculation during the application focus attempt.
  // oxlint-disable-next-line typescript/unbound-method -- Reflect.apply passes the original element as this.
  const focus = HTMLElement.prototype.focus
  HTMLElement.prototype.focus = function () {
    if (!watched(this)) return Reflect.apply(focus, this, arguments)
    record("focus attempt before", { target: describe(this) })
    const result = Reflect.apply(focus, this, arguments)
    record("focus attempt after", { target: describe(this) })
    return result
  }
}

export async function recordAuthHeaderFocus(page: Page) {
  await page.addInitScript(installFocusObserver)
  return async () => {
    const trace = await page.evaluate(() =>
      (
        window as Window & {
          authFocusDiagnostic?: () => { events: object[]; dropped: number }
        }
      ).authFocusDiagnostic?.(),
    )
    for (const event of trace?.events ?? []) console.log("AUTH_FOCUS " + JSON.stringify(event))
    console.log(
      "AUTH_FOCUS_END " + JSON.stringify({ dropped: trace?.dropped ?? 0, available: !!trace }),
    )
  }
}

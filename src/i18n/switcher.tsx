"use client"
import { usePathname } from "next/navigation"
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react"

import { MenuIcon } from "../menu-icon"
import { asPagePath, metadataFor, type PagePath } from "../routes"
import {
  closeSiteMenu,
  focusMenuRow,
  leaveSiteMenu,
  menuRows,
  openedSiteMenu,
  openSiteMenu,
  useSiteMenu,
} from "../site-menu"
import { relabelLinks, updateDisplay } from "./browser"
import { message } from "./messages"
import { currencyFor, locales, type Locale } from "./preferences"
import type { Display } from "./server"
const names = { en: "English", ja: "日本語", "zh-CN": "简体中文", ko: "한국어" }
const subscribeToHydration = () => () => {}
function subscribeToDisplay(change: () => void) {
  document.addEventListener("luster-display", change)
  return () => document.removeEventListener("luster-display", change)
}

function relabel(path: PagePath | null, locale: Locale) {
  const url = new URL(location.href)
  url.searchParams.set("lang", locale)
  history.replaceState(null, "", url)
  const meta = metadataFor(path, locale)
  relabelLinks(document, locale)
  const ld = document.querySelector<HTMLScriptElement>('script[type="application/ld+json"]')
  if (ld)
    ld.textContent = JSON.stringify({
      ...JSON.parse(ld.textContent ?? "{}"),
      inLanguage: locale,
      url: meta.openGraph.url,
    })
  document.title = meta.title
  document.querySelector("link[rel=canonical]")?.setAttribute("href", meta.openGraph.url)
  for (const name of [
    "description",
    "og:description",
    "twitter:description",
    "og:title",
    "twitter:title",
    "og:url",
  ])
    document
      .querySelector('meta[name="' + name + '"], meta[property="' + name + '"]')
      ?.setAttribute(
        "content",
        name === "og:url"
          ? meta.openGraph.url
          : name.endsWith("title")
            ? meta.title
            : meta.description,
      )
}

const icons = {
  globe:
    "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM3 12h18M12 3c2.2 0 4 4 4 9s-1.8 9-4 9-4-4-4-9 1.8-9 4-9",
  down: "m6 9 6 6 6-6",
}
const triggers = ".menu-trigger, .account-trigger"
const triggerOf = (target: EventTarget) =>
  target instanceof Element ? target.closest<HTMLElement>(triggers) : null

/** The right end of the header and its account and site panels. */
export function SiteMenu({
  initial,
  account,
  children,
}: {
  initial: Display
  account: ReactNode
  children: ReactNode
}) {
  const path = asPagePath(usePathname() ?? "")
  const locale = useSyncExternalStore(
    subscribeToDisplay,
    () => document.documentElement.lang as Locale,
    () => initial.locale,
  )
  const opened = useSiteMenu()
  const accountOpen = opened?.view === "account"
  const siteOpen = opened?.view === "site"
  const [languagesFor, setLanguagesFor] = useState<typeof opened>(null)
  const languages = siteOpen && languagesFor === opened
  const choices = locales.filter((choice) => choice !== locale)
  const interactive = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  )
  const sitePanel = useRef<HTMLDivElement>(null)
  const accountPanel = useRef<HTMLDivElement>(null)
  const activePanel = accountOpen ? accountPanel : sitePanel
  const languageList = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    document.dispatchEvent(new Event("luster-header-menu"))
    const panel = activePanel.current
    if (!opened || !panel) return
    // A closed panel keeps its scroll position.
    panel.scrollTop = 0
    const focusFirst = () => {
      const rows = menuRows(panel)
      const row = opened.returnTo && rows.includes(opened.returnTo) ? opened.returnTo : rows[0]
      focusMenuRow(panel, row, opened.byKey)
    }
    focusFirst()
    if (panel.contains(document.activeElement)) return
    // Right after a sheet closes, WebKit can keep the page inert, or this panel at display: none, until the next frame.
    // The focus is then nowhere, or still on what opened the menu. Focus that has moved on to something else stays there.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const focus = document.activeElement
        if (focus === document.body || focus === opened.opener) focusFirst()
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [opened, activePanel])
  useEffect(() => {
    if (!opened) return
    // Focus that has moved on to something else stays there.
    const close = (event?: MouseEvent | KeyboardEvent) => {
      const focus = document.activeElement
      if (
        focus === document.body ||
        focus === opened.opener ||
        focus?.id === "content" ||
        activePanel.current?.contains(focus)
      )
        closeSiteMenu(event)
      else leaveSiteMenu()
    }
    const outside = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return
      if (triggerOf(event.target) || event.target.closest(".operation-toast")) return
      if (activePanel.current?.contains(event.target)) return
      // A sheet can close synchronously and reopen the menu before this click reaches the document.
      const fromClosedSheet = event
        .composedPath()
        .some((target) => target instanceof Element && target.matches("dialog.sheet:not([open])"))
      if (fromClosedSheet) return
      close(event)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return
      event.preventDefault()
      close(event)
    }
    document.addEventListener("click", outside)
    document.addEventListener("keydown", escape)
    window.addEventListener("pagehide", leaveSiteMenu)
    // Back and Forward. `luster-route` would also close a menu opened just as the page arrives.
    window.addEventListener("popstate", leaveSiteMenu)
    return () => {
      document.removeEventListener("click", outside)
      document.removeEventListener("keydown", escape)
      window.removeEventListener("pagehide", leaveSiteMenu)
      window.removeEventListener("popstate", leaveSiteMenu)
    }
  }, [opened, activePanel])
  useEffect(() => {
    const panel = sitePanel.current
    const list = languageList.current
    if (!languages || !panel || !list) return
    // On a low screen the panel scrolls along as the languages open, so all three end up in view.
    const follow = new ResizeObserver(() => {
      const end = panel.getBoundingClientRect().top + panel.clientHeight
      const by = list.getBoundingClientRect().bottom - end
      if (by > 0) panel.scrollTop += Math.ceil(by)
    })
    follow.observe(list)
    return () => follow.disconnect()
  }, [languages])
  function choose(next: Locale, event: MouseEvent) {
    closeSiteMenu(event)
    document.cookie =
      "luster_locale=" +
      next +
      "; Path=/; Max-Age=31536000; SameSite=Lax" +
      (location.protocol === "https:" ? "; Secure" : "")
    relabel(path, next)
    document.documentElement.lang = next
    document.documentElement.dataset.currency = currencyFor(next)
    updateDisplay()
  }
  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Tab") {
      closeSiteMenu(event.nativeEvent)
      return
    }
    if (event.key === " " && event.target instanceof HTMLAnchorElement) {
      event.preventDefault()
      event.target.click()
      return
    }
    const rows = menuRows(event.currentTarget)
    const index = rows.findIndex((row) => row === event.target)
    const next = {
      ArrowDown: (index + 1) % rows.length,
      ArrowUp: (index + rows.length - 1) % rows.length,
      Home: 0,
      End: rows.length - 1,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    focusMenuRow(event.currentTarget, rows[next])
  }
  return (
    <>
      {/* account-menu.ts puts the account's button in here, so both buttons are handled from their parent. */}
      <div
        className="header-controls"
        onClick={(event) => {
          const trigger = triggerOf(event.target)
          if (!trigger) return
          if (openedSiteMenu()?.opener === trigger) closeSiteMenu(event.nativeEvent)
          else openSiteMenu(trigger, event.nativeEvent)
        }}
        onKeyDown={(event) => {
          const trigger = triggerOf(event.target)
          if (!trigger || event.key !== "ArrowDown") return
          event.preventDefault()
          const panel = activePanel.current
          if (openedSiteMenu()?.opener === trigger && panel) focusMenuRow(panel, menuRows(panel)[0])
          else openSiteMenu(trigger, event.nativeEvent)
        }}
      >
        {account}
        <button
          type="button"
          className="menu-trigger"
          disabled={!interactive}
          aria-label={message("Menu", locale)}
          aria-haspopup="menu"
          aria-expanded={siteOpen}
          aria-controls="site-menu-panel"
        >
          <span aria-hidden="true" />
          <span aria-hidden="true" />
          <span aria-hidden="true" />
        </button>
      </div>
      <div
        ref={accountPanel}
        id="account-menu-panel"
        className="site-menu-panel"
        data-open={accountOpen ? "" : undefined}
        data-switch={accountOpen && opened.switching ? "" : undefined}
        inert={!accountOpen}
        role="menu"
        aria-label={message("Account", locale)}
        onKeyDown={onMenuKeyDown}
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest("a"))
            closeSiteMenu(event.nativeEvent)
        }}
      >
        {/* account-menu.ts replaces these rows once it knows who is here. */}
        <div
          id="menu-account"
          className="menu-group"
          role="group"
          aria-label={message("Account", locale)}
          aria-busy="true"
        >
          {["address", "deposit", "coins"].map((row) => (
            <div key={row} className="menu-row" aria-hidden="true">
              <span className="sk" />
              <span className="sk" />
            </div>
          ))}
        </div>
        <div id="menu-sign-out" className="menu-group" role="group" />
      </div>
      <div
        ref={sitePanel}
        id="site-menu-panel"
        className="site-menu-panel"
        data-open={siteOpen ? "" : undefined}
        data-switch={siteOpen && opened.switching ? "" : undefined}
        inert={!siteOpen}
        role="menu"
        aria-label={message("Menu", locale)}
        onKeyDown={onMenuKeyDown}
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest("a"))
            closeSiteMenu(event.nativeEvent)
        }}
      >
        <div className="menu-group" role="group">
          {children}
        </div>
        <div className="menu-group" role="group">
          <button
            type="button"
            role="menuitem"
            className="menu-row"
            tabIndex={-1}
            aria-expanded={languages}
            aria-controls="site-menu-languages"
            onClick={() => setLanguagesFor(languages ? null : opened)}
          >
            <MenuIcon d={icons.globe} />
            <span>
              {message("Language", locale)}
              <span className="sr-only"> {names[locale]}</span>
            </span>
            <MenuIcon d={icons.down} className="menu-end" />
          </button>
          <div
            ref={languageList}
            id="site-menu-languages"
            className="menu-languages"
            role="group"
            aria-label={message("Language", locale)}
            inert={!languages}
          >
            <div>
              {choices.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  role="menuitem"
                  className="menu-row"
                  lang={choice}
                  tabIndex={-1}
                  onClick={(event) => choose(choice, event.nativeEvent)}
                >
                  {names[choice]}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

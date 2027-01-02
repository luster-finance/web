import { fileURLToPath } from "node:url"

import type { Plugin } from "vite"

const bridge = fileURLToPath(new URL("../src/route-commit.ts", import.meta.url))
const leavingImports = fileURLToPath(new URL("../src/leaving-imports.ts", import.meta.url))
const cardDeparture = fileURLToPath(
  new URL("../src/edition/market-departure-entry.ts", import.meta.url),
)

function replaceOnce(code: string, original: string, replacement: string) {
  const first = code.indexOf(original)
  if (first === -1 || code.lastIndexOf(original) !== first)
    throw new Error("Recheck the Luster route commit adapter against this Vinext version.")
  return code.replace(original, () => replacement)
}

// Vinext 1.4.4 exposes navigation start, but keeps approved commits internal.
// Keep its RSC loader, race checks, URL publication and history restore; adapt only those commits.
function navigationController(code: string) {
  code = replaceOnce(
    code,
    "function restoreHistorySnapshotVisibleState(options) {",
    `function restoreHistorySnapshotVisibleState(options) {
		// A shallow language change can retain the previous server-rendered tree.
		if (!sameRouteLocale(createSnapshotPathAndSearch(options.state.navigationSnapshot), options.targetHref)) return false;`,
  )
  return replaceOnce(
    code,
    `dispatchApprovedVisibleCommit(renderId, approvedCommit, options.pendingRouterState, options.visibleCommitMode ?? "transition", shouldRepublishPendingRouterState(options));`,
    `siteRouteTransition(createSnapshotPathAndSearch(getBrowserRouterState().navigationSnapshot), options.targetHref, options.actionType === "traverse");
        dispatchApprovedVisibleCommit(renderId, approvedCommit, options.pendingRouterState, options.visibleCommitMode ?? "transition", shouldRepublishPendingRouterState(options));`,
  )
}

function browserEntry(code: string) {
  code = replaceOnce(
    code,
    "readHistoryState: () => window.history.state,",
    "readHistoryState: readCardDepartureHistory,",
  )
  code = replaceOnce(
    code,
    'replaceHistoryState: (state, href, land) => replaceHistoryStateWithoutNotify(state, "", href, land),',
    `replaceHistoryState: (state, href, land) => {
      const replace = () => replaceHistoryStateWithoutNotify(state, "", href, land);
      if (land) replace();
      else replaceCardDepartureHistory(state, href, replace);
    },`,
  )
  // The router's own tests for a payload it would use without asking the server: a settled, fresh prefetch for the
  // same request, or the fresh response of an earlier visit.
  code +=
    "\nregisterSettledPrefetch((href) => {" +
    "\n\tif (!hasBrowserRouterState()) return false;" +
    "\n\tconst url = new URL(href, window.location.origin);" +
    "\n\tconst targetPathAndSearch = formatRscRequestPath(url);" +
    '\n\tconst interceptionContext = getRequestState("navigate", url.pathname).interceptionContext;' +
    "\n\tconst mountedSlotsHeader = getMountedSlotIdsHeader(getBrowserRouterState().elements);" +
    "\n\tif (peekSettledPrefetchResponseForNavigation({" +
    "\n\t\tadditionalRscUrls: []," +
    "\n\t\tbypassNavigationCache: false," +
    "\n\t\tinterceptionContext," +
    "\n\t\tmountedSlotsHeader," +
    '\n\t\tnavigationKind: "navigate",' +
    "\n\t\ttargetPathAndSearch" +
    "\n\t}) !== null) return true;" +
    "\n\tconst visited = findVisitedResponseForFullPrefetch(visitedResponseCache, [targetPathAndSearch], interceptionContext, mountedSlotsHeader);" +
    "\n\treturn (visited?.navigationFreshUntil ?? 0) > Date.now();" +
    "\n});\n"
  // Vinext's full prefetch can promote a previously visited payload for another five
  // minutes. Keep history-only entries available for traversal, but not for this seed.
  code = replaceOnce(
    code,
    "=> findVisitedResponseForFullPrefetch(visitedResponseCache, rscUrls, interceptionContext, mountedSlotsHeader),",
    `=> findVisitedResponseForFullPrefetch(visitedResponseCache,
      rscUrls.filter(url => !findVisitedResponseCacheEntry(visitedResponseCache, url, interceptionContext)?.entry.navigationReuseRevoked),
      interceptionContext, mountedSlotsHeader),`,
  )
  // Both restore paths know which navigation committed. Reuse the shell's prefetch after
  // invalidation and outside the commit, unless another navigation has superseded it.
  code += `
function scheduleHistoryMenuPrefetch(navId) {
	if (document.visibilityState !== "visible") return;
	requestAnimationFrame(() => {
		if (browserNavigationController.isCurrentNavigation(navId))
			document.dispatchEvent(new Event("luster-history-restored"));
	});
}
`
  code = replaceOnce(
    code,
    'if (renderOutcome !== "committed") return;',
    'if (renderOutcome !== "committed") return;\n\t\t\t\tif (navigationKind === "traverse") scheduleHistoryMenuPrefetch(navId);',
  )
  code = replaceOnce(
    code,
    "else flushPendingHistoryRestoreCommit();\n\treturn true;",
    "else flushPendingHistoryRestoreCommit();\n\tscheduleHistoryMenuPrefetch(navId);\n\treturn true;",
  )
  return replaceOnce(
    code,
    "const snapshotNavigationId = browserNavigationController.beginNavigation();",
    `const snapshotNavigationId = browserNavigationController.beginNavigation();
        if (hasBrowserRouterState()) siteRouteTransition(
            createSnapshotPathAndSearch(getBrowserRouterState().navigationSnapshot), href, true);`,
  )
}

function gateProgrammaticPrefetch(code: string) {
  code = replaceOnce(
    code,
    '\t\t\tconst kind = options?.kind === "full" ? "full" : "auto";',
    '\t\t\tconst kind = options?.kind === "full" ? "full" : "auto";\n\t\t\tconst isWanted = kind === "full" ? options?.lusterPrefetchWanted : undefined;',
  )
  code = replaceOnce(
    code,
    "\t\t\tif (setup.cancelled) return;\n\t\t\tconst cacheKey = AppElementsWire.encodeCacheKey(rscUrl, interceptionContext);",
    "\t\t\tif (setup.cancelled || isWanted?.() === false) return;\n\t\t\tconst cacheKey = AppElementsWire.encodeCacheKey(rscUrl, interceptionContext);",
  )
  code = replaceOnce(
    code,
    '\t\t\t}), "low");\n\t\t\tprefetchRscResponse(rscUrl, reusable',
    '\t\t\t}), "low", isWanted);\n\t\t\tprefetchRscResponse(rscUrl, reusable',
  )
  // Tells the caller when the prefetch is over, whether its payload arrived, failed or was not needed.
  code = replaceOnce(
    code,
    "\t\tconst setup = beginPrefetchSetup(fullHref);\n",
    "\t\tconst setup = beginPrefetchSetup(fullHref);\n\t\tlet payload;\n",
  )
  code = replaceOnce(
    code,
    '\t\t\t\tprefetchKind: "navigation"\n\t\t\t});\n\t\t})().catch(',
    '\t\t\t\tprefetchKind: "navigation"\n\t\t\t});\n\t\t\tpayload = getPrefetchCache().get(cacheKey)?.pending;\n\t\t})().catch(',
  )
  code = replaceOnce(
    code,
    "\t\t\tpendingPrefetchSetups.delete(setup);\n\t\t});\n",
    "\t\t\tpendingPrefetchSetups.delete(setup);\n\t\t}).then(() => payload).then(() => options?.lusterPrefetchSettled?.());\n",
  )
  return code
}

function navigationShims(code: string) {
  // Save the scroll position alongside the startup metadata for the entry being left.
  code = replaceOnce(
    code,
    "function saveScrollPosition() {\n\treplaceHistoryStateWithoutNotify({\n\t\t...window.history.state ?? {},",
    "function saveScrollPosition() {\n\treplaceHistoryStateWithoutNotify({\n\t\t...readCardDepartureHistory() ?? {},",
  )
  // Keep the deferred metadata through both writes: replacing the language URL and claiming its tree.
  code = replaceOnce(
    code,
    `\t\t\tconst previousHistoryState = window.history.state;
\t\t\tstate.originalReplaceState.call(window.history, createExternalHistoryStatePreservingMetadata(data, window.history.state), unused, url);
\t\t\tgetNavigationRuntime()?.functions.claimCurrentHistoryTreeSnapshot?.("replace", previousHistoryState);`,
    `\t\t\tconst previousHistoryState = readCardDepartureHistory();
\t\t\treplaceExternalCardDepartureHistory(url, () => {
\t\t\t\tstate.originalReplaceState.call(window.history, createExternalHistoryStatePreservingMetadata(data, previousHistoryState), unused, url);
\t\t\t\tgetNavigationRuntime()?.functions.claimCurrentHistoryTreeSnapshot?.("replace", previousHistoryState);
\t\t\t});`,
  )
  return (
    `import { readCardDepartureHistory, replaceExternalCardDepartureHistory } from ${JSON.stringify(cardDeparture)};\n` +
    gateProgrammaticPrefetch(code)
  )
}

export function vinextRouteCommit(): Plugin {
  return {
    name: "luster:vinext-route-commit",
    enforce: "pre",
    transform: {
      filter: {
        id: /[/\\]vinext[/\\]dist[/\\](?:server[/\\]app-browser-(?:entry|navigation-controller)|shims[/\\](?:navigation|app-router-scroll|internal[/\\]client-reference-loader))\.js$/,
      },
      handler(code, id) {
        // The import behind every client component React waits for. React turns its failure into the error screen.
        if (id.endsWith("/shims/internal/client-reference-loader.js"))
          return (
            `import { importWhileStaying } from ${JSON.stringify(leavingImports)};\n` +
            replaceOnce(
              code,
              "() => import(\n\t\t\t\t/* @vite-ignore */\n\t\t\t\tfile\n)",
              "() => importWhileStaying(() => import(\n\t\t\t\t/* @vite-ignore */\n\t\t\t\tfile\n))",
            )
          )
        if (id.endsWith("/shims/app-router-scroll.js")) {
          // Vinext leaves the position alone while the new page's first element is inside the viewport, even behind
          // the sticky header. A long list then leaves a shorter page scrolled as far as it goes. Always start at 0.
          code = replaceOnce(
            code,
            "\tif (topOfElementInViewport(target, viewportHeight)) return;\n",
            "",
          )
          // The router has already positioned the page. A second scroll while focusing the
          // detail's back link can move WebKit a frame later, underneath the fixed header.
          return replaceOnce(
            code,
            "target.focus();",
            `target.focus({ preventScroll: consumed.hash === null && target.matches('a.back-link[data-locale-path="/market"]') });`,
          )
        }
        if (id.endsWith("/shims/navigation.js")) return navigationShims(code)
        const controller = id.endsWith("navigation-controller.js")
        const adapt = controller ? navigationController : browserEntry
        return (
          `import { registerSettledPrefetch, sameRouteLocale, siteRouteTransition } from ${JSON.stringify(bridge)};\n` +
          (controller
            ? ""
            : `import { readCardDepartureHistory, replaceCardDepartureHistory } from ${JSON.stringify(cardDeparture)};\n`) +
          adapt(code)
        )
      },
    },
  }
}

import { fileURLToPath } from "node:url"

import type { Plugin } from "vite"

const bridge = fileURLToPath(new URL("../src/route-commit.ts", import.meta.url))
const leavingImports = fileURLToPath(new URL("../src/leaving-imports.ts", import.meta.url))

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
  code = replaceOnce(
    code,
    "if (republishPendingRouterState) startTransition",
    `if (visibleCommitMode === "synchronous") flushSync(() => setter(committedState));
			else if (republishPendingRouterState) startTransition`,
  )
  code = replaceOnce(
    code,
    `options.beforeCommit?.();
		dispatchVisibleCommit(approval.approvedCommit);`,
    `const commit = () => {
			options.beforeCommit?.();
			dispatchVisibleCommit(approval.approvedCommit);
		};
		if (options.scheduleCommit) options.scheduleCommit(commit);
		else commit();`,
  )
  return replaceOnce(
    code,
    `dispatchApprovedVisibleCommit(renderId, approvedCommit, options.pendingRouterState, options.visibleCommitMode ?? "transition", shouldRepublishPendingRouterState(options));`,
    `const from = createSnapshotPathAndSearch(getBrowserRouterState().navigationSnapshot);
			const transition = siteRouteTransition(from, options.targetHref, options.actionType === "traverse");
			const publish = (mode) => dispatchApprovedVisibleCommit(renderId, approvedCommit, options.pendingRouterState, mode, shouldRepublishPendingRouterState(options));
			if (transition) {
				let published = false;
				await transition(async () => {
					if (!isCurrentNavigation(options.navId)) return;
					published = true;
					publish("synchronous");
					await committed;
				});
				if (!published) {
					pendingNavigationCommits.delete(renderId);
					pendingNavigationPrePaintEffects.delete(renderId);
					pendingNavigationFailureTargets.delete(renderId);
					releaseRenderSnapshot(renderId);
					settlePendingBrowserRouterState(options.pendingRouterState);
					consumeAppRouterScrollIntent(options.scrollIntent ?? null);
					return "no-commit";
				}
			} else publish(options.visibleCommitMode ?? "transition");`,
  )
}

function browserEntry(code: string) {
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
    "function restoreHistoryStateSnapshot(historyState, navId, onApprovedBeforeCommit, restoreCopiedExternalHistoryEntry = false) {",
    `function restoreHistoryStateSnapshot(historyState, navId, onApprovedBeforeCommit, restoreCopiedExternalHistoryEntry = false, scheduleCommit) {
	const finishRestore = () => {
		clientNavigationCacheGeneration += 1;
		revokeHistoryRestoreNavigationReuse(visitedResponseCache);
		disableNavigationResponsePrefetchCacheReuse();
		if (restoreCopiedExternalHistoryEntry) commitClientNavigationState(navId, { releaseSnapshot: false });
		else flushPendingHistoryRestoreCommit();
		scheduleHistoryMenuPrefetch(navId);
	};`,
  )
  code = replaceOnce(
    code,
    `targetHref: window.location.href
			})
		});
	});
	if (!restored) return false;
	clientNavigationCacheGeneration += 1;
	revokeHistoryRestoreNavigationReuse(visitedResponseCache);
	disableNavigationResponsePrefetchCacheReuse();
	if (restoreCopiedExternalHistoryEntry) commitClientNavigationState(navId, { releaseSnapshot: false });
	else flushPendingHistoryRestoreCommit();`,
    `targetHref: window.location.href,
				scheduleCommit: scheduleCommit && ((commit) => scheduleCommit(() => {
					flushSync(commit);
					finishRestore();
				}))
			})
		});
	});
	if (!restored) return false;
	if (!scheduleCommit) finishRestore();`,
  )
  code = replaceOnce(
    code,
    `if (restoreHistoryStateSnapshot(event.state, snapshotNavigationId, () => {
			navigationAbortCoordinator.abortActive();
			notifyAppRouterTransitionStart(href, "traverse");
		}, isExternalHistoryEntry)) {`,
    `const transition = hasBrowserRouterState() && siteRouteTransition(
			createSnapshotPathAndSearch(getBrowserRouterState().navigationSnapshot), href, true);
		const finish = () => {`,
  )
  return replaceOnce(
    code,
    `browserNavigationController.finalizeNavigation(snapshotNavigationId, null);
			return;
		}
		browserNavigationController.finalizeNavigation(snapshotNavigationId, null);
		handlePopstate(event);`,
    `browserNavigationController.finalizeNavigation(snapshotNavigationId, null);
		};
		const scheduleCommit = transition && ((commit) => queueMicrotask(() => {
			if (!browserNavigationController.isCurrentNavigation(snapshotNavigationId)) return;
			void transition(() => {
				if (!browserNavigationController.isCurrentNavigation(snapshotNavigationId)) return;
				if (location.href !== href) {
					browserNavigationController.finalizeNavigation(snapshotNavigationId, null);
					return;
				}
				commit();
				finish();
			});
		}));
		if (restoreHistoryStateSnapshot(event.state, snapshotNavigationId, () => {
			navigationAbortCoordinator.abortActive();
			notifyAppRouterTransitionStart(href, "traverse");
		}, isExternalHistoryEntry, scheduleCommit)) {
			if (!scheduleCommit) finish();
			return;
		}
		browserNavigationController.finalizeNavigation(snapshotNavigationId, null);
		handlePopstate(event);`,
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
  return code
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
        if (id.endsWith("/shims/navigation.js")) return gateProgrammaticPrefetch(code)
        const adapt = id.endsWith("navigation-controller.js") ? navigationController : browserEntry
        return (
          `import { registerSettledPrefetch, sameRouteLocale, siteRouteTransition } from ${JSON.stringify(bridge)};\n` +
          adapt(code)
        )
      },
    },
  }
}

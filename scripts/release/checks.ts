import { spawn, type ChildProcess } from "node:child_process"
import { readFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { join } from "node:path"

import {
  config,
  configPath,
  measurementValues,
  sha256,
  stageDist,
  staticHashes,
  type Hashes,
  type StaticManifest,
} from "./artifacts"
import {
  checkEdge,
  checkInventory,
  checkLocalAssets,
  checkObservers,
  mainPages,
} from "./assets-check"
import { bridgeDeadline, monotonicMs } from "./clock"
import type { BridgeIdentity } from "./observer"
import { failuresText, mergeFailures } from "./page-failures"
import { checkPages, exceptionDetails } from "./pages"
import { command, origin, parseJSON, quietEnv, ReleaseError, requireCheck, stages } from "./process"
import { quoteCheck } from "./quote-check"
import type { Observer } from "./store"

const [phase, ...args] = process.argv.slice(2)
const output = process.env.LUSTER_RELEASE_CHECK_DIR!
const attempt = process.env.LUSTER_RELEASE_CHECK_ATTEMPT ?? phase
const bridge = process.env.LUSTER_RELEASE_BRIDGE
  ? parseJSON<BridgeIdentity>("bridgeの版ID", process.env.LUSTER_RELEASE_BRIDGE)
  : undefined
const probe = `release-probe-${process.pid}-${crypto.randomUUID()}`
const observers = () =>
  parseJSON<Observer[]>("観測地点", process.env.LUSTER_RELEASE_OBSERVERS ?? "")

async function localPort() {
  const listener = createServer()
  const port = await new Promise<number>((resolve, reject) => {
    listener.once("error", reject)
    listener.listen(0, "127.0.0.1", () => {
      const address = listener.address()
      if (typeof address === "object" && address) resolve(address.port)
      else reject(new Error("Missing port"))
    })
  })
  await new Promise<void>((resolve, reject) =>
    listener.close((error) => (error ? reject(error) : resolve())),
  )
  return port
}

type LocalWorker = {
  process: ChildProcess
  url: string
  causes: Set<string>
  port: number
}

function dev(wrangler: string, path: string, state: string, port: number): LocalWorker {
  const child = spawn(
    wrangler,
    [
      "dev",
      "--local",
      "--config",
      path,
      "--port",
      String(port),
      "--ip",
      "127.0.0.1",
      "--inspector-port",
      "0",
      "--persist-to",
      state,
      // The Worker sees the hostname of the configured route and redirects plain HTTP there.
      "--upstream-protocol",
      "https",
    ],
    {
      detached: true,
      env: {
        ...process.env,
        ...quietEnv,
        CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
        CLOUDFLARE_INCLUDE_PROCESS_ENV: "false",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
  const causes = new Set<string>()
  const collect = (data: Buffer) => {
    for (const [, cause] of data.toString().matchAll(/cause: '([a-z-]+)'/g)) causes.add(cause)
  }
  child.stdout.on("data", collect)
  child.stderr.on("data", collect)
  child.once("error", () => {})
  return { process: child, url: `http://127.0.0.1:${port}`, port, causes }
}

async function closeWorker(child: LocalWorker) {
  const { pid } = child.process
  if (!pid) return
  const signal = (value: NodeJS.Signals | 0) => {
    try {
      process.kill(-pid, value)
      return true
    } catch {
      return false
    }
  }
  const wait = async () => {
    for (let attempt = 0; attempt < 30 && signal(0); attempt++) await Bun.sleep(100)
  }
  signal("SIGTERM")
  await wait()
  if (signal(0)) {
    signal("SIGKILL")
    await wait()
  }
  requireCheck(!signal(0), "ローカルWorkerを終了できません。")
  const listener = createServer()
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject)
    listener.listen(child.port, "127.0.0.1", resolve)
  })
  await new Promise<void>((resolve, reject) =>
    listener.close((error) => (error ? reject(error) : resolve())),
  )
}

async function ready(child: LocalWorker) {
  const deadline = performance.now() + 45_000
  do {
    requireCheck(
      child.process.pid && child.process.exitCode === null && !child.process.signalCode,
      "ローカルWorkerが起動できません。",
    )
    const reply = await fetch(`${child.url}/_next/static/chunks/${probe}.js`, {
      signal: AbortSignal.timeout(800),
    }).catch(() => undefined)
    if (reply) {
      requireCheck(
        reply.status === 404 &&
          reply.headers.get("cache-control") === "no-store" &&
          (await reply.arrayBuffer()).byteLength === 0,
        "ローカルWorkerの静的ファイル404が不正です。",
      )
      return
    }
    await Bun.sleep(200)
  } while (performance.now() < deadline)
  throw new Error("Local Worker startup timed out")
}

const measurementOf = (dist: string) => {
  const values = measurementValues(config(configPath(dist)), "next")
  return { id: String(values.GA4_MEASUREMENT_ID), frame: String(values.GA4_FRAME_ORIGIN) }
}

async function local(rollout: string, extra: string[]) {
  const checks = join(output, "local")
  mkdirSync(checks, { recursive: true })
  const wrangler = join(process.cwd(), "node_modules/.bin/wrangler")
  const children: LocalWorker[] = []
  let cleanupTask: Promise<void[]> | undefined
  const cleanup = () => (cleanupTask ??= Promise.all(children.map(closeWorker)))
  const cancellation = new AbortController()
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const
  const interrupt = () => {
    cancellation.abort()
    void cleanup().catch(() => {})
  }
  for (const signal of signals) process.once(signal, interrupt)
  try {
    for (const stage of stages) {
      const path = configPath(stageDist(rollout, stage))
      await command(
        `${stage}のdeploy dry run`,
        [wrangler, "deploy", "--config", path, "--dry-run"],
        { timeout: 90_000, signal: cancellation.signal },
      )
      await command(
        `${stage}のversions upload dry run`,
        [
          wrangler,
          "versions",
          "upload",
          "--no-experimental-provision",
          "--config",
          path,
          "--dry-run",
        ],
        { timeout: 90_000, signal: cancellation.signal },
      )
      const persist = join(checks, `state-${stage}`)
      const d1 = join(checks, `d1-${stage}.json`)
      const settings = config(path)
      writeFileSync(
        d1,
        JSON.stringify({
          name: settings.name,
          compatibility_date: settings.compatibility_date,
          d1_databases: settings.d1_databases?.map((binding) => ({
            ...binding,
            migrations_dir: join(process.cwd(), "migrations"),
          })),
        }),
      )
      try {
        await command(
          `${stage}のローカルD1準備`,
          ["bun", "run", "db:prepare", "--local", "--config", d1, "--persist-to", persist],
          { timeout: 90_000, signal: cancellation.signal },
        )
      } finally {
        rmSync(d1, { force: true })
      }
      const port = await localPort()
      cancellation.signal.throwIfAborted()
      const child = dev(wrangler, path, persist, port)
      children.push(child)
      await ready(child)
    }
    const manifest = parseJSON<StaticManifest>(
      "assets.json",
      readFileSync(join(rollout, "assets.json"), "utf8"),
    )
    const quote = await Promise.all(
      children.map((child, index) =>
        quoteCheck(child, config(configPath(stageDist(rollout, stages[index]))).vars),
      ),
    )
    const [bridge, next] = children
    const [assets, inventory] = await Promise.all([
      Promise.all([bridge, next].map((child) => checkLocalAssets(child.url, manifest, probe))),
      checkInventory(next.url, join(process.cwd(), "tests/inventory.sha256")),
    ])
    const pages = []
    for (const child of [bridge, next]) {
      pages.push(
        await checkPages(
          child.url,
          join(checks, child === bridge ? "bridge" : "next"),
          child === bridge ? [] : extra,
          true,
          {
            signal: cancellation.signal,
            // wrangler dev gives the Worker the hostname of the configured route.
            measurement: child === next ? measurementOf(stageDist(rollout, "next")) : undefined,
          },
        ),
      )
    }
    const quoteFailed = quote.findIndex(({ passed }) => !passed)
    const assetsFailed = assets.findIndex(({ passed }) => !passed)
    const pagesFailed = pages.findIndex(({ passed }) => !passed)
    const summary =
      quoteFailed >= 0
        ? `${stages[quoteFailed]}のローカル見積もり拒否を確認できません。`
        : assetsFailed >= 0
          ? `${stages[assetsFailed]}の静的ファイルが一致しません。`
          : !inventory.passed
            ? "在庫のSHA-256またはContent-Typeが一致しません。"
            : pagesFailed >= 0
              ? `${stages[pagesFailed]} ${pages[pagesFailed].summary}`
              : undefined
    return {
      passed: summary === undefined,
      summary,
      quote,
      assets,
      inventory,
      pages,
    }
  } finally {
    await cleanup()
    for (const signal of signals) process.off(signal, interrupt)
  }
}

async function run() {
  if (phase === "local") return local(args[0], args.slice(1))
  if (phase === "production")
    return checkPages(origin, join(output, phase), args.slice(1), false, {
      measurement: measurementOf(args[0]),
      bridge,
    })
  if (phase === "baseline") {
    const runs = []
    for (const run of [1, 2])
      runs.push(
        await checkPages(origin, join(output, `${phase}-${run}`), args, false, {
          skipMissing: true,
        }),
      )
    const failures = mergeFailures(runs.map((run) => run.failures))
    const broken = failures.filter(({ mustRestore }) => mustRestore)
    return {
      passed: !broken.length,
      failures,
      runs,
      summary: broken.length ? `公開中の版 ${failuresText(broken)}` : undefined,
    }
  }
  // The restored version can predate the analytics settings.
  if (phase === "restored-pages")
    return checkPages(origin, join(output, attempt), args, false, { bridge })
  if (phase === "observers") return checkObservers(origin, observers(), args[0])
  const read = <T>(path: string) => parseJSON<T>("照合表", readFileSync(path, "utf8"))
  if (phase === "restored-edge") {
    const [dist, comparison] = args
    const { active, before, retained } = read<{
      active: Hashes
      before?: Hashes
      retained?: Hashes
    }>(comparison)
    const previous = staticHashes(dist)
    return checkEdge(origin, observers(), {
      dist,
      before,
      retained,
      manifest: { previous, next: {} },
      previousActive: active,
      pages: mainPages,
      pageStatic: active,
      probeID: probe,
      bridge,
    })
  }
  if (phase === "bridge" || phase === "next") {
    const [dist, rollout, ...extra] = args
    const manifest = read<StaticManifest>(join(rollout, "assets.json"))
    const promotion =
      phase === "bridge"
        ? parseJSON<BridgeIdentity & { confirmedAt: number; manifestHash: string }>(
            "bridgeの照合条件",
            extra[0],
          )
        : undefined
    if (promotion)
      requireCheck(
        sha256(JSON.stringify(manifest)) === promotion.manifestHash,
        "bridgeの静的ファイル照合表がビルド時と一致しません。",
      )
    const { active, before } = read<{ active: Hashes; before?: Hashes }>(
      join(rollout, "previous.json"),
    )
    const result = await checkEdge(origin, observers(), {
      dist,
      before,
      manifest,
      previousActive: active,
      pages: phase === "next" ? [...mainPages, ...extra] : mainPages,
      pageStatic: phase === "next" ? manifest.next : active,
      probeID: probe,
      bridge,
      promotion: promotion && {
        ...promotion,
        // The process clock starts at a different origin from the release command's.
        confirmedAt: promotion.confirmedAt - monotonicMs() + performance.now(),
      },
    })
    if (promotion && result.promotion?.expiresAt !== undefined)
      result.promotion.expiresAt = Math.min(
        promotion.confirmedAt + bridgeDeadline,
        result.promotion.expiresAt + monotonicMs() - performance.now(),
      )
    return result
  }
  throw new Error("Unknown check")
}

try {
  console.log("LUSTER_RELEASE_CHECKS " + JSON.stringify(await run()))
} catch (error) {
  console.log(
    "LUSTER_RELEASE_CHECKS " +
      JSON.stringify({
        passed: false,
        phase,
        summary: error instanceof ReleaseError ? error.message : "検証処理で例外が発生しました。",
        exception: exceptionDetails(error),
      }),
  )
}

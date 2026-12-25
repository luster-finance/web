// Preloaded into the release process: its deadlines and pauses pass FAKE_CLOCK times faster.
const speed = Number(process.env.FAKE_CLOCK)
const now = performance.now.bind(performance)
const { sleep } = Bun
performance.now = () => now() * speed
Bun.sleep = (duration) => sleep(Number(duration) / speed)

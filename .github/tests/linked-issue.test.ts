import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const template = await Bun.file(".github/pull_request_template.md").text()
const workflow = Bun.YAML.parse(await Bun.file(".github/workflows/linked-issue.yml").text()) as {
  jobs: Record<string, { steps: { shell?: string; run?: string }[] }>
}
const validator = workflow.jobs["linked-issue"].steps.find(
  (step) => step.shell === "python3 {0}",
)!.run!
const url = "https://linear.app/luster-finance/issue/LUS-114"
const body = template.replace("https://linear.app/luster-finance/issue/LUS-NUMBER", url)
const task = "- [ ] I tested the change locally."
const nextTask = "- [ ] I added or updated automated tests, or explained why none were needed."

function validate(markdown: string) {
  const dir = mkdtempSync(join(tmpdir(), "linked-issue-"))
  try {
    const event = join(dir, "event.json")
    writeFileSync(event, JSON.stringify({ pull_request: { body: markdown } }))
    writeFileSync(join(dir, "luster-pr-template.md"), template)
    return spawnSync("python3", ["-c", validator], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_EVENT_PATH: event, RUNNER_TEMP: dir },
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe("PR body validation", () => {
  test.each([
    ["the template with a full Linear URL", body],
    [
      "both checked marks and an unchecked item with a nested reason",
      body
        .replace(task, `${task}\n  - Run with the local Markdown parser.`)
        .replace(nextTask, nextTask.replace("[ ]", "[X]"))
        .replace("- [ ] This PR is small", "- [x] This PR is small"),
    ],
    [
      "a GitHub Markdown link",
      body.replace(url, "[issue](https://github.com/luster-finance/web/issues/114)"),
    ],
    [
      "an image wrapped in a Markdown issue link",
      body.replace(url, `[![issue](/icon.png)](${url})`),
    ],
    ["a Linear HTML link", body.replace(url, `<a href="${url}">issue</a>`)],
    ["a cross-section reference link", body.replace(url, "[issue][lus]") + `\n[lus]: ${url}\n`],
  ])("accepts %s", (_name, markdown) => {
    const result = validate(markdown)
    expect(result.status, result.stderr + result.stdout).toBe(0)
  })

  test.each([
    ["a missing heading", body.replace("## ELI5\n", "")],
    ["misspelled headings", body.replace("## ELI5", "## Eli5")],
    [
      "reordered headings",
      body
        .replace("## Testing", "## Performance")
        .replace("## Performance\n\n<!-- Describe", "## Testing\n\n<!-- Describe"),
    ],
    ["a duplicate heading", body + "\n## ELI5\n"],
    ["a heading in an HTML comment", body.replace("## ELI5", "<!-- ## ELI5 -->")],
    ["a heading in a code fence", body.replace("## ELI5", "```md\n## ELI5\n```")],
    ["an HTML heading", body.replace("## ELI5", "<h2>ELI5</h2>")],
    ["an extra HTML heading", body + "\n<h2>ELI5</h2>\n"],
    ["a missing task", body.replace(task + "\n", "")],
    ["a reworded task", body.replace(task, "- [ ] I tested it locally.")],
    ["reordered tasks", body.replace(`${task}\n${nextTask}`, `${nextTask}\n${task}`)],
    ["a task in another section", body.replace(task + "\n", "") + `\n${task}\n`],
    ["a task in a code fence", body.replace(task, `\`\`\`md\n${task}\n\`\`\`\n`)],
    ["a task in an HTML comment", body.replace(task, `<!-- ${task} -->\n`)],
    ["an abbreviated issue reference", body.replace(url, "LUS-114")],
    ["a URL in another section", body.replace(url, "") + `\n${url}\n`],
    [
      "a URL under a second, HTML Linked Issue heading",
      body.replace(url, "") + `\n<h2>Linked Issue</h2>\n\n${url}\n`,
    ],
    ["a URL in a comment", body.replace(url, `<!-- ${url} -->`)],
    ["a URL in a code fence", body.replace(url, `\`\`\`\n${url}\n\`\`\``)],
    [
      "a Markdown issue link only in image alt text",
      body.replace(url, `![[issue](${url})](/icon.png)`),
    ],
    [
      "an HTML issue link only in image alt text",
      body.replace(url, `![<a href="${url}">issue</a>](/icon.png)`),
    ],
  ])("rejects %s", (_name, markdown) => {
    const result = validate(markdown)
    expect(result.status, result.stderr + result.stdout).toBe(1)
    expect(result.stdout).toContain("::error::")
  })
})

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
const url = "https://github.com/luster-finance/web/issues/114"
const linearUrl = "https://linear.app/luster-finance/issue/LUS-114"
const body = template.replace("\n## Visual Proof", `\nCloses ${url}\n\n## Visual Proof`)
const task = "- [ ] I tested the change locally."
const nextTask = "- [ ] I added or updated automated tests, or explained why none were needed."
const summaryStart = "<!-- This is an auto-generated comment: release notes by coderabbit.ai -->"
const summaryEnd = "<!-- end of auto-generated comment: release notes by coderabbit.ai -->"
const summaryHeading = "## Summary by CodeRabbit"
const summary = `
${summaryStart}

<!-- coderabbit-ai-generated:v1 -->

${summaryHeading}

* **Style**
  * Updated navigation icons.

${summaryEnd}
`
const inSummary = (markdown: string) => `${summaryStart}\n\n${markdown}\n\n${summaryEnd}`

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
    ["the template with a full GitHub issue URL", body],
    [
      "both checked marks and an unchecked item with a nested reason",
      body
        .replace(task, `${task}\n  - Run with the local Markdown parser.`)
        .replace(nextTask, nextTask.replace("[ ]", "[X]"))
        .replace("- [ ] This PR is small", "- [x] This PR is small"),
    ],
    ["a Refs line", body.replace(`Closes ${url}`, `Refs ${url}`)],
    ["a Markdown link", body.replace(url, `[issue](${url})`)],
    [
      "an image wrapped in a Markdown issue link",
      body.replace(url, `[![issue](/icon.png)](${url})`),
    ],
    ["an HTML link", body.replace(url, `<a href="${url}">issue</a>`)],
    ["a cross-section reference link", body.replace(url, "[issue][ref]") + `\n[ref]: ${url}\n`],
    ["a CodeRabbit summary at the end", body + summary],
    ["a CodeRabbit summary with CRLF line endings", (body + summary).replaceAll("\n", "\r\n")],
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
    ["an abbreviated issue reference", body.replace(url, "#114")],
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
    ["a CodeRabbit heading without markers", `${body}\n${summaryHeading}\n`],
    ["a CodeRabbit summary without its end marker", body + summary.replace(summaryEnd, "")],
    ["a CodeRabbit summary without its start marker", body + summary.replace(summaryStart, "")],
    [
      "a CodeRabbit marker with other text on its line",
      body + summary.replace(summaryStart, `${summaryStart} note`),
    ],
    ["an extra heading after a CodeRabbit summary", `${body}${summary}\n## Extra\n`],
    [
      "a template heading only in a CodeRabbit summary",
      body.replace("## ELI5", inSummary("## ELI5")),
    ],
    [
      "an issue URL only in a CodeRabbit summary",
      body.replace(`Closes ${url}`, inSummary(`Closes ${url}`)),
    ],
  ])("rejects %s", (_name, markdown) => {
    const result = validate(markdown)
    expect(result.status, result.stderr + result.stdout).toBe(1)
    expect(result.stdout).toContain("::error::")
  })

  test.each([
    ["the untouched template", template],
    ["a Linear URL", body.replace(url, linearUrl)],
    ["a Linear Markdown link", body.replace(url, `[issue](${linearUrl})`)],
    ["a Linear HTML link", body.replace(url, `<a href="${linearUrl}">issue</a>`)],
  ])("asks for a GitHub issue URL for %s", (_name, markdown) => {
    const result = validate(markdown)
    expect(result.status, result.stderr + result.stdout).toBe(1)
    expect(result.stdout).toContain(
      "::error::Paste a full Luster GitHub issue URL under '## Linked Issue'.",
    )
  })
})

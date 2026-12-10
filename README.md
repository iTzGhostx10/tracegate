# Tracegate: release readiness for regulated teams

**Is every requirement in this release backed by current, passing test evidence?**

Teams that build medical-device, automotive or financial software must prove, release by release, that every requirement was verified. Today that proof is a spreadsheet someone rebuilds before each audit. It goes stale the moment a requirement changes. Tracegate answers the question inside Jira, from the trace links the team already keeps, and turns the answer into an evidence page in Confluence.

Built on Atlassian Forge for Codegeist 2026 (category: Apps for Specialized Industries).

## What it does

- **Release readiness check (Jira project page).** Pick a release (fix version) and Tracegate gives a verdict: READY, AT RISK or BLOCKED. It shows the share of requirements fully verified and every gap, ordered by severity, each with a concrete fix.
- **Seven checks an auditor would run:**

  | Gap | Severity | Meaning |
  |---|---|---|
  | No verifying test | blocker | The requirement has no linked test. |
  | Failing test | blocker | A linked test's latest result is a fail. |
  | Open defect | blocker | An unresolved bug is linked to the requirement. |
  | **Stale evidence** | high | The requirement's text changed *after* its test passed, so the evidence covers an old version. Detected from the Jira issue history. |
  | Test not run | medium | A linked test has no recorded result. |
  | Not approved | medium | The requirement was never approved. |
  | Untraced test | low | A test in the release verifies no requirement. |

- **Trace matrix.** Requirement → tests (with result and date) → open defects.
- **Traceability issue panel.** On any requirement it shows its tests, defects and gaps. On a test it shows the requirements it is evidence for.
- **Requirement-change watcher.** When someone edits the text of a requirement whose tests already passed, Tracegate comments on the requirement with the tests to re-run, so the team finds out at the moment of the change, not at the audit. It uses a Forge trigger on issue updates, ignores the app's own events and can be switched off per project.
- **Evidence pack (Confluence).** One click publishes a dated page with the verdict, trace matrix, open gaps, method and a sign-off table.
- **Rovo agent: Release Readiness Auditor.** Ask "Is release 2.4.0 ready to ship?" or "What should we fix first before the audit?". The agent calls the same check through a Forge action and answers only from what Jira contains.
- **MCP server.** A `rovo:mcp` module exposes the same two tools, *Get release readiness* and *Get requirement trace*, to any MCP client: IDE agents, Rovo and other agents. A developer can ask "is PUMP-3 verified?" without leaving the editor.
- **Sample release in one click.** An empty project offers to load release 2.4.0 of an infusion-pump app: 7 requirements, 8 tests and 1 defect, where every check fires. Judges and new users can try everything in a minute.

## How it works

- Requirements, tests and defects are recognised by label or issue type. The defaults are the labels `requirement` and `test`, the issue types `Requirement`, `Test` and `Bug`, and the result labels `passed` and `failed`. Everything is configurable per project in the Settings tab.
- A link of any type between a requirement and a test is a trace link, so no special link types or custom fields are needed.
- A result's date is read from the issue changelog. It is compared with the last change to the requirement's summary or description to detect stale evidence.
- All Jira and Confluence calls run **as the current user** (`asUser`), so nobody sees issues they cannot already open.
- **Runs on Atlassian.** There is no egress and no external service: data never leaves the Atlassian cloud. See [PRIVACY.md](PRIVACY.md).
- The analysis is a pure, deterministic module (`src/core`) with unit tests. There is no LLM in the check itself. Rovo only explains the result.

## Install and try (for judges)

1. Open the installation link from the Devpost submission and install Tracegate on your Jira site (Confluence on the same site is needed only for the evidence pack).
2. Open any Jira project and choose **Tracegate** in the project sidebar (Apps).
3. In an empty project, click **Load sample release**. The check runs on release 2.4.0 and shows the verdict BLOCKED with 7 gaps.
4. Explore the **Gaps** and **Trace matrix** tabs, then open a requirement (for example the "Lock the screen" one) to see the **Traceability** panel.
5. In **Evidence pack**, choose a space and click **Publish evidence pack**.
6. With Rovo enabled, click **Ask the Rovo auditor**, or open Rovo chat and pick the *Release Readiness Auditor* agent.

## Develop

```bash
npm install
npm test          # unit tests for the analysis, evidence page and Jira payload mapping
npm run typecheck
npx forge login   # once, with an Atlassian API token
npx forge register && npx forge deploy && npx forge install
```

## License

MIT

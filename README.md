# Change Evidence Pack (Codegeist 2026)

Forge app for regulated fintech teams. On any Jira work item it checks whether the change is audit-ready
(SOX / SOC 2 / PCI change management), shows the gaps, and publishes an audit evidence page to Confluence.

- **Jira issue panel** (UI Kit): verdict, 7 control results, linked PRs and reviewers, full audit trail, publish button.
- **Rovo agent** "Change Evidence Auditor" with three reusable actions: `collect-change-evidence`, `audit-release`, `publish-evidence-pack`.
- **Teamwork Graph**: reads PRs, builds and deployments linked to the work item (`jiraWorkItemDevelopmentArtifacts`).
  Falls back to PR web links on the Jira issue if the graph has no data.

## Controls

| ID | Control | Fails when |
|---|---|---|
| CM-01 | Change is documented | No description (warns if no risk / rollback notes) |
| CM-02 | Independent approval | No approval, or only the assignee / PR author approved |
| CM-03 | Traceable to code | No linked PR |
| CM-04 | Peer review | A PR has no approval from someone other than its author |
| CM-05 | Testing evidence | No passing build and no test notes |
| CM-06 | Approved before prod deploy | Production deploy happened before approval |
| CM-07 | Closed against a release | Open, or done without a fix version (warning) |

Approval is detected from a workflow transition into a status like "Approved" / "Ready for release", or a comment
such as "Approved" / "Signed off" (negations like "not approved" are ignored).

## Setup

1. Node.js 22.23+ (or 24 LTS) and `npm install -g @forge/cli@latest`
2. `forge login` (Atlassian API token from https://id.atlassian.com/manage-profile/security/api-tokens)
3. `npm install`, then `forge register` (writes the app id into `manifest.yml`)
4. `forge deploy`
5. `forge install --site <your-site>.atlassian.net --product jira` and again with `--product confluence`

Tests: `npm test`. Manifest checks: `forge lint`.

## Demo data

`scripts/seed-demo.mjs` creates a Payments (PAY) project with release 2026.12.1, five fintech changes that each
trigger a different result, and an AUDIT Confluence space. Set `JIRA_SITE`, `JIRA_EMAIL`, `JIRA_API_TOKEN`
and optionally `SECOND_USER_EMAIL` (a second site user who plays the developer), then run
`node scripts/seed-demo.mjs`. Re-running skips tickets that already exist.

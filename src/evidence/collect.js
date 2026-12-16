import { fetchIssueEvidence, searchReleaseIssues } from './jira.js';
import { fetchDevArtifacts, mergeDevEvidence } from './twg.js';
import { evaluate } from './checks.js';
import { rethrowIfNeedsAuthentication } from './errors.js';

/**
 * Teamwork Graph identifies PR authors and reviewers by Atlassian account ID but usually leaves their
 * names empty. Everyone who matters for the audit (implementer, approver) also appears on the ticket,
 * so we name them from the ticket's own people instead of asking for an extra user-lookup scope.
 */
export function resolvePeople(base, dev) {
  const names = new Map();
  const add = (u) => u?.accountId && u.displayName && names.set(u.accountId, u.displayName);
  add(base.issue.assignee);
  add(base.issue.reporter);
  base.transitions.forEach((t) => add(t.by));
  base.comments.forEach((c) => add(c.by));
  const label = (id, name) => name || (id ? names.get(id) || 'Atlassian user (not on this ticket)' : null);
  return {
    ...dev,
    prs: dev.prs.map((p) => ({
      ...p,
      author: label(p.authorId, p.author),
      reviewers: p.reviewers.map((r) => ({ ...r, name: label(r.accountId, r.name) || 'Unknown reviewer' })),
    })),
  };
}

/** Collects all evidence for one issue and evaluates the controls. */
export async function buildEvidencePack({ issueKey, cloudId, as = 'user' }) {
  const base = await fetchIssueEvidence(issueKey, { as });
  const graph = await fetchDevArtifacts({ cloudId, issueId: base.issue.id, optionalConsent: as === 'app' });
  const evidence = { ...base, dev: resolvePeople(base, mergeDevEvidence(graph, base.remoteLinks)) };
  const evaluation = evaluate(evidence);
  return {
    generatedAt: new Date().toISOString(),
    issue: evidence.issue,
    links: evidence.links,
    dev: evidence.dev,
    ...evaluation,
  };
}

/** Compact version for the Rovo agent: enough to reason about, small enough for the context window. */
export function summariseForAgent(pack) {
  return {
    issueKey: pack.issue.key,
    summary: pack.issue.summary,
    status: pack.issue.status,
    verdict: pack.verdict,
    controls: pack.controls.map((c) => ({ id: c.id, name: c.name, status: c.status, detail: c.detail, evidence: c.evidence.slice(0, 3) })),
    pullRequests: pack.dev.prs.map((p) => ({ title: p.title, url: p.url, author: p.author, reviewers: p.reviewers })),
    devDataSource: pack.dev.source,
    devDataNote: pack.dev.note,
  };
}

/** Evaluates every work item in a release. Runs in small batches to stay within rate limits. */
export async function auditRelease({ projectKey, fixVersion, cloudId }) {
  const issues = await searchReleaseIssues(projectKey, fixVersion);
  const rows = [];
  for (let i = 0; i < issues.length; i += 5) {
    const batch = issues.slice(i, i + 5);
    const packs = await Promise.all(
      batch.map((it) =>
        buildEvidencePack({ issueKey: it.key, cloudId }).catch((error) => {
          rethrowIfNeedsAuthentication(error);
          return { error: error.message, issue: it };
        })
      )
    );
    for (const p of packs) {
      if (p.error) {
        rows.push({ issueKey: p.issue.key, summary: p.issue.summary, verdict: 'ERROR', gaps: [p.error] });
      } else {
        rows.push({
          issueKey: p.issue.key,
          summary: p.issue.summary,
          verdict: p.verdict,
          gaps: p.controls.filter((c) => c.status === 'fail' || c.status === 'warn').map((c) => `${c.id} ${c.status}: ${c.detail}`),
        });
      }
    }
  }
  const tally = rows.reduce((acc, r) => ({ ...acc, [r.verdict]: (acc[r.verdict] || 0) + 1 }), {});
  return { projectKey, fixVersion, total: rows.length, tally, changes: rows };
}

/*
 * Change-management controls modelled on what SOX / SOC 2 / PCI auditors sample for each production change.
 * Pure functions: input is the normalised evidence object, output is a list of control results.
 * Result status: 'pass' | 'warn' | 'fail' | 'na'.
 */

const APPROVAL_STATUS = /approv|ready (for|to) (release|deploy|prod)|\bcab\b/i;
// A comment counts as approval only when it says "approved"/"LGTM" or records a change-approval sign-off
// (e.g. "CAB sign-off"). A bare "signed off" is too broad: test notes say "UAT signed off by QA",
// which is test evidence, not approval of the change.
const APPROVAL_COMMENT = /\b(approved|approve this|lgtm|(cab|change|release)[- ](sign[- ]?off|signed off))\b/i;
const NEGATION = /\b(not approved|unapproved|reject(ed)?|do not approve|cannot approve)\b/i;
const TEST_EVIDENCE = /\b(tested|test plan|test evidence|test results?|unit tests?|integration tests?|regression|uat|qa (passed|sign[- ]?off|approved))\b/i;
const RISK_NOTES = /\b(rollback|roll back|back-?out|risk|impact)\b/i;
const SUCCESS = /success|passed|successful|completed/i;
const FAILURE = /fail|error|broken/i;
const PRODUCTION = /prod/i;

export const CONTROLS = {
  'CM-01': 'Change is documented',
  'CM-02': 'Independent approval recorded',
  'CM-03': 'Code change is traceable to the ticket',
  'CM-04': 'Code peer reviewed by someone other than the author',
  'CM-05': 'Testing evidence exists',
  'CM-06': 'Approved before production deployment',
  'CM-07': 'Change closed against a release',
};

const result = (id, status, detail, evidence = []) => ({ id, name: CONTROLS[id], status, detail, evidence });
const time = (iso) => (iso ? new Date(iso).getTime() : NaN);
const sameUser = (a, b) => Boolean(a && b && ((a.accountId && a.accountId === b.accountId) || (!a.accountId && a.displayName === b.displayName)));

/** Approval events from workflow transitions and comments. */
export function findApprovals(evidence) {
  const fromStatus = evidence.transitions
    .filter((t) => APPROVAL_STATUS.test(t.to || ''))
    .map((t) => ({ at: t.at, by: t.by, via: 'workflow', detail: `Moved to "${t.to}"` }));
  const fromComments = evidence.comments
    .filter((c) => APPROVAL_COMMENT.test(c.text) && !NEGATION.test(c.text))
    .map((c) => ({ at: c.at, by: c.by, via: 'comment', detail: c.text.slice(0, 140) }));
  return [...fromStatus, ...fromComments].sort((a, b) => time(a.at) - time(b.at));
}

function checkDocumented({ issue }) {
  const text = issue.descriptionText || '';
  if (text.length < 20) return result('CM-01', 'fail', 'The ticket has no meaningful description of the change.');
  if (!RISK_NOTES.test(text)) {
    return result('CM-01', 'warn', 'Description exists but has no risk, impact or rollback notes.', [`${text.length} characters of description`]);
  }
  return result('CM-01', 'pass', 'Description includes the change and its risk or rollback notes.', [`${text.length} characters of description`]);
}

function checkApproval(evidence, approvals, prAuthors) {
  const { issue } = evidence;
  if (approvals.length === 0) {
    return result('CM-02', 'fail', 'No approval found in the workflow history or comments.');
  }
  const independent = approvals.filter(
    (a) => !sameUser(a.by, issue.assignee) && !prAuthors.has(a.by?.accountId) && !prAuthors.has(a.by?.displayName)
  );
  const cite = (a) => `${a.by?.displayName || 'Unknown'} on ${a.at?.slice(0, 10)} (${a.via}: ${a.detail})`;
  if (independent.length === 0) {
    return result(
      'CM-02',
      'fail',
      'Every approval came from the assignee or the code author (no segregation of duties).',
      approvals.map(cite)
    );
  }
  return result('CM-02', 'pass', `Approved by ${independent[0].by?.displayName}, who is independent of the implementer.`, independent.map(cite));
}

// Declined or abandoned PRs never shipped, so auditors ignore them for traceability and review.
const DECLINED = /declined|rejected|abandoned|superseded/i;
const livePrs = (dev) => dev.prs.filter((p) => !DECLINED.test(String(p.status || '')));
const declinedNote = (dev) =>
  dev.prs.filter((p) => DECLINED.test(String(p.status || ''))).map((p) => `Ignored (declined): ${p.title}`);

function checkTraceable({ dev }) {
  const prs = livePrs(dev);
  if (prs.length === 0) {
    const why = dev.note ? ` (${dev.note})` : '';
    return result('CM-03', 'fail', `No pull request is linked to this ticket${why}.`);
  }
  return result(
    'CM-03',
    'pass',
    `${prs.length} pull request(s) linked.`,
    prs.map((p) => `${p.title}${p.url ? ` <${p.url}>` : ''}`).concat(declinedNote(dev))
  );
}

function checkPeerReview({ dev }) {
  const prs = livePrs(dev);
  if (prs.length === 0) return result('CM-04', 'na', 'No pull requests to review.');
  const unreviewed = [];
  const unknown = [];
  const ok = [];
  for (const pr of prs) {
    if (!pr.reviewersKnown) {
      unknown.push(pr.title);
      continue;
    }
    // Compare by Atlassian account ID when Teamwork Graph provides one; fall back to display names.
    const isAuthor = (r) => (r.accountId && pr.authorId ? r.accountId === pr.authorId : r.name === pr.author);
    const approvers = pr.reviewers.filter((r) => r.approved && !isAuthor(r));
    if (approvers.length === 0) unreviewed.push(pr.title);
    else ok.push(`${pr.title}: authored by ${pr.author || 'unknown'}, approved by ${approvers.map((r) => r.name || 'unknown').join(', ')}`);
  }
  if (unreviewed.length) {
    return result('CM-04', 'fail', `${unreviewed.length} PR(s) have no approval from someone other than the author.`, unreviewed.map((t) => `Unreviewed: ${t}`).concat(ok));
  }
  if (unknown.length) {
    return result('CM-04', 'warn', `Reviewer data is unavailable for ${unknown.length} PR(s), so peer review cannot be verified.`, unknown.map((t) => `Unverified: ${t}`).concat(ok));
  }
  return result('CM-04', 'pass', 'Every PR has an approval from someone other than its author.', ok);
}

function checkTesting({ issue, comments, dev }) {
  const goodBuilds = dev.builds.filter((b) => SUCCESS.test(b.state || ''));
  const badBuilds = dev.builds.filter((b) => FAILURE.test(b.state || ''));
  const notes = [issue.descriptionText, ...comments.map((c) => c.text)].filter((t) => TEST_EVIDENCE.test(t || ''));
  const evidence = [
    ...goodBuilds.map((b) => `Build passed: ${b.name}`),
    ...notes.map((t) => `Test note: ${t.slice(0, 120)}`),
  ];
  if (goodBuilds.length || notes.length) {
    if (badBuilds.length && !goodBuilds.length) {
      return result('CM-05', 'warn', 'Test notes exist but the linked builds failed.', evidence.concat(badBuilds.map((b) => `Build failed: ${b.name}`)));
    }
    return result('CM-05', 'pass', 'Testing evidence found.', evidence);
  }
  return result('CM-05', 'fail', 'No passing build and no test notes in the description or comments.');
}

function checkApprovedBeforeDeploy({ dev }, approvals) {
  const prodDeploys = dev.deployments.filter((d) => PRODUCTION.test(`${d.environmentType || ''} ${d.environment || ''}`));
  if (prodDeploys.length === 0) return result('CM-06', 'na', 'No production deployment is linked to this ticket.');
  const firstDeploy = prodDeploys.map((d) => time(d.updated)).filter(Number.isFinite).sort((a, b) => a - b)[0];
  const firstApproval = approvals.map((a) => time(a.at)).filter(Number.isFinite).sort((a, b) => a - b)[0];
  if (!Number.isFinite(firstApproval)) {
    return result('CM-06', 'fail', 'Deployed to production with no recorded approval.', prodDeploys.map((d) => `${d.name} (${d.environment})`));
  }
  if (!Number.isFinite(firstDeploy)) {
    return result('CM-06', 'warn', 'Production deployment found but its time is unknown.');
  }
  if (firstDeploy < firstApproval) {
    return result('CM-06', 'fail', 'Production deployment happened before the change was approved.', [
      `First production deploy: ${new Date(firstDeploy).toISOString()}`,
      `First approval: ${new Date(firstApproval).toISOString()}`,
    ]);
  }
  return result('CM-06', 'pass', 'Change was approved before it reached production.', [
    `First approval: ${new Date(firstApproval).toISOString()}`,
    `First production deploy: ${new Date(firstDeploy).toISOString()}`,
  ]);
}

function checkClosure({ issue }) {
  const done = issue.statusCategory === 'done';
  if (!done) return result('CM-07', 'warn', `Change is still open (status "${issue.status}").`);
  if (issue.fixVersions.length === 0) return result('CM-07', 'warn', 'Change is done but not assigned to a release (fix version).');
  return result('CM-07', 'pass', `Closed in release ${issue.fixVersions.join(', ')}.`, [`Resolved ${issue.resolutionDate?.slice(0, 10) || ''}`.trim()]);
}

export function verdictFor(results) {
  if (results.some((r) => r.status === 'fail')) return 'GAPS_FOUND';
  if (results.some((r) => r.status === 'warn')) return 'NEEDS_REVIEW';
  return 'AUDIT_READY';
}

/** Runs all controls and returns the evaluated pack. */
export function evaluate(evidence) {
  const approvals = findApprovals(evidence);
  const prAuthors = new Set(evidence.dev.prs.flatMap((p) => [p.authorId, p.author]).filter(Boolean));
  const controls = [
    checkDocumented(evidence),
    checkApproval(evidence, approvals, prAuthors),
    checkTraceable(evidence),
    checkPeerReview(evidence),
    checkTesting(evidence),
    checkApprovedBeforeDeploy(evidence, approvals),
    checkClosure(evidence),
  ];
  const counts = controls.reduce((acc, c) => ({ ...acc, [c.status]: (acc[c.status] || 0) + 1 }), {});
  return { verdict: verdictFor(controls), counts, controls, approvals, timeline: buildTimeline(evidence, approvals) };
}

/** One chronological audit trail across Jira and the dev tools. */
export function buildTimeline(evidence, approvals) {
  const { issue, transitions, dev } = evidence;
  const events = [
    { at: issue.created, what: 'Ticket created', who: issue.reporter?.displayName },
    ...transitions.map((t) => ({ at: t.at, what: `Status: ${t.from} → ${t.to}`, who: t.by?.displayName })),
    ...approvals.filter((a) => a.via === 'comment').map((a) => ({ at: a.at, what: `Approval comment: ${a.detail}`, who: a.by?.displayName })),
    ...dev.prs.filter((p) => p.updated).map((p) => ({ at: p.updated, what: `PR ${p.status || 'updated'}: ${p.title}`, who: p.author })),
    ...dev.builds.filter((b) => b.updated).map((b) => ({ at: b.updated, what: `Build ${b.state || ''}: ${b.name}`.trim(), who: null })),
    ...dev.deployments.filter((d) => d.updated).map((d) => ({ at: d.updated, what: `Deploy to ${d.environment || 'environment'} ${d.state || ''}`.trim(), who: null })),
  ];
  return events.filter((e) => e.at).sort((a, b) => time(a.at) - time(b.at));
}

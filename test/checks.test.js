import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, findApprovals } from '../src/evidence/checks.js';
import { mergeDevEvidence, normaliseArtifacts } from '../src/evidence/twg.js';
import { renderEvidencePage } from '../src/evidence/confluence.js';

const dev = { id: 'u-dev', displayName: 'Dana Dev' };
const lead = { accountId: 'u-lead', displayName: 'Lee Lead' };
const devUser = { accountId: dev.id, displayName: dev.displayName };

function baseEvidence(overrides = {}) {
  return {
    issue: {
      id: '10001',
      key: 'PAY-142',
      summary: 'Raise daily ACH limit for premium accounts',
      issueType: 'Story',
      priority: 'High',
      status: 'Done',
      statusCategory: 'done',
      assignee: devUser,
      reporter: lead,
      created: '2026-12-01T09:00:00.000Z',
      resolutionDate: '2026-12-05T17:00:00.000Z',
      fixVersions: ['2026.12.1'],
      descriptionText: 'Raise limit from 10k to 25k. Risk: fraud exposure. Rollback: revert config flag.',
    },
    transitions: [
      { at: '2026-12-02T10:00:00.000Z', by: devUser, from: 'To Do', to: 'In Progress' },
      { at: '2026-12-03T15:00:00.000Z', by: lead, from: 'In Review', to: 'Approved' },
      { at: '2026-12-05T17:00:00.000Z', by: devUser, from: 'Approved', to: 'Done' },
    ],
    comments: [{ at: '2026-12-03T12:00:00.000Z', by: devUser, text: 'Unit tests and regression suite passed.' }],
    links: [],
    remoteLinks: [],
    dev: {
      source: 'teamwork-graph',
      note: null,
      prs: [
        {
          id: 'pr1',
          title: 'PAY-142 raise ACH limit',
          url: 'https://bitbucket.org/acme/pay/pull-requests/7',
          author: 'Dana Dev',
          reviewersKnown: true,
          reviewers: [{ name: 'Sam Senior', approved: true }],
        },
      ],
      builds: [{ name: 'pay-ci #88', state: 'SUCCESSFUL', updated: '2026-12-03T11:00:00.000Z' }],
      deployments: [
        { name: 'deploy #12', state: 'SUCCESSFUL', environment: 'Production', environmentType: 'PRODUCTION', updated: '2026-12-04T09:00:00.000Z' },
      ],
    },
    ...overrides,
  };
}

const status = (pack, id) => pack.controls.find((c) => c.id === id).status;

test('a fully evidenced change is audit-ready', () => {
  const pack = evaluate(baseEvidence());
  assert.equal(pack.verdict, 'AUDIT_READY', JSON.stringify(pack.controls, null, 2));
  assert.ok(pack.timeline.length >= 5);
});

test('self-approval by the assignee fails segregation of duties', () => {
  const e = baseEvidence();
  e.transitions[1].by = devUser;
  const pack = evaluate(e);
  assert.equal(status(pack, 'CM-02'), 'fail');
  assert.equal(pack.verdict, 'GAPS_FOUND');
});

test('deploying to production before approval fails CM-06', () => {
  const e = baseEvidence();
  e.dev.deployments[0].updated = '2026-12-03T08:00:00.000Z';
  assert.equal(status(evaluate(e), 'CM-06'), 'fail');
});

test('PR approved only by its author fails peer review', () => {
  const e = baseEvidence();
  e.dev.prs[0].reviewers = [{ name: 'Dana Dev', approved: true }];
  assert.equal(status(evaluate(e), 'CM-04'), 'fail');
});

test('no linked PR fails traceability and peer review is n/a', () => {
  const pack = evaluate(baseEvidence({ dev: { source: 'none', note: null, prs: [], builds: [], deployments: [] } }));
  assert.equal(status(pack, 'CM-03'), 'fail');
  assert.equal(status(pack, 'CM-04'), 'na');
  assert.equal(status(pack, 'CM-06'), 'na');
});

test('"not approved" comments are not treated as approval', () => {
  const e = baseEvidence({ transitions: [] });
  e.comments = [{ at: '2026-12-03T12:00:00.000Z', by: lead, text: 'Not approved until the fraud team signs off.' }];
  assert.equal(findApprovals(e).length, 0);
});

test('test sign-off comments are not approvals, CAB sign-off is', () => {
  const e = baseEvidence({ transitions: [] });
  e.comments = [
    { at: '2026-12-03T10:00:00.000Z', by: lead, text: 'Test evidence: regression passed. UAT signed off by Payments Ops on staging.' },
    { at: '2026-12-03T11:00:00.000Z', by: lead, text: 'CAB sign-off recorded for 2026.12.1.' },
  ];
  const approvals = findApprovals(e);
  assert.equal(approvals.length, 1);
  assert.match(approvals[0].detail, /CAB sign-off/);
});

test('source is web links when the graph returned no PRs', () => {
  const graph = { source: 'teamwork-graph', note: null, prs: [], builds: [], deployments: [] };
  const merged = mergeDevEvidence(graph, [{ title: 'PR 7', url: 'https://bitbucket.org/acme/pay/pull-requests/7' }]);
  assert.equal(merged.source, 'jira-web-link');
});

test('PR web links in Jira count as PR evidence with unknown reviewers', () => {
  const graph = { source: 'none', note: 'unavailable', prs: [], builds: [], deployments: [] };
  const merged = mergeDevEvidence(graph, [{ title: 'PR 7', url: 'https://bitbucket.org/acme/pay/pull-requests/7' }, { title: 'Spec', url: 'https://example.com/spec' }]);
  assert.equal(merged.source, 'jira-web-link');
  assert.equal(merged.prs.length, 1);
  const pack = evaluate(baseEvidence({ dev: merged }));
  assert.equal(status(pack, 'CM-04'), 'warn');
});

test('Teamwork Graph nodes are normalised by type', () => {
  const out = normaliseArtifacts(
    {
      edges: [
        { node: { __typename: 'ExternalPullRequest', id: 'a', title: 'PR', reviewers: [{ approvalStatus: 'APPROVED', user: { name: 'Sam' } }] } },
        { node: { __typename: 'ExternalDeployment', id: 'b', environment: { displayName: 'prod', type: 'PRODUCTION' } } },
        { node: { __typename: 'ExternalRepository', id: 'c' } },
      ],
    },
    'detailed'
  );
  assert.equal(out.prs[0].reviewers[0].approved, true);
  assert.equal(out.deployments[0].environmentType, 'PRODUCTION');
});

test('Confluence page escapes user content', () => {
  const e = baseEvidence();
  e.issue.summary = '<script>alert(1)</script>';
  const pack = { ...evaluate(e), issue: e.issue, dev: e.dev, generatedAt: '2026-12-16T10:00:00.000Z' };
  const html = renderEvidencePage(pack, 'https://acme.atlassian.net');
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('ac:name="status"'));
});

test('consent errors are re-thrown so Forge can show its Allow access prompt', async () => {
  const { rethrowIfNeedsAuthentication } = await import('../src/evidence/errors.js');
  const consent = Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' });
  assert.throws(() => rethrowIfNeedsAuthentication(consent), /Authentication Required/);
  assert.doesNotThrow(() => rethrowIfNeedsAuthentication(new Error('Issue does not exist')));
});

test('missing Teamwork Graph consent is carried through so the panel can offer to connect', () => {
  const graph = { source: 'none', detail: 'none', note: 'connect', prs: [], builds: [], deployments: [], needsConsent: true };
  const links = [{ title: 'PR #7', url: 'https://bitbucket.org/acme/repo/pull-requests/7', application: '' }];
  const dev = mergeDevEvidence(graph, links);
  assert.equal(dev.needsConsent, true);
  assert.equal(dev.source, 'jira-web-link');
  assert.equal(dev.prs.length, 1);
});

test('declined PRs are ignored for traceability and peer review', () => {
  const pr = (id, status, approved) => ({
    id, title: `PR #${id}`, status, url: `https://bitbucket.org/x/y/pull-requests/${id}`, author: 'Dev Engineer',
    reviewersKnown: true, reviewers: approved ? [{ name: 'Vaibhav Dabhi', approved: true }] : [], source: 'teamwork-graph',
  });
  const evidence = {
    issue: { key: 'PAY-5', summary: 's', status: 'Done', statusCategory: 'done', assignee: null, reporter: null, created: '2026-12-16T00:00:00Z', resolutionDate: '2026-12-16T01:00:00Z', fixVersions: ['2026.12.1'], descriptionText: 'Change. Rollback: revert.', projectKey: 'PAY' },
    transitions: [], comments: [], links: [], remoteLinks: [],
    dev: { source: 'teamwork-graph', prs: [pr(4, 'DECLINED', false), pr(5, 'OPEN', true)], builds: [], deployments: [] },
  };
  const cm04 = evaluate(evidence).controls.find((c) => c.id === 'CM-04');
  assert.equal(cm04.status, 'pass');
  const cm03 = evaluate(evidence).controls.find((c) => c.id === 'CM-03');
  assert.match(cm03.detail, /^1 pull request/);
});

test('Teamwork Graph PRs: names come from account IDs and web links to the same PR are not duplicated', async () => {
  const { resolvePeople } = await import('../src/evidence/collect.js');
  const graph = normaliseArtifacts({ edges: [{ node: {
    __typename: 'ExternalPullRequest', id: 'ari:pr', pullRequestId: '3', title: 'PAY-1 Raise limit', status: 'OPEN',
    url: 'https://bitbucket.org/{ws-uuid}/{repo-uuid}/pull-requests/3',
    author: { name: null, externalId: 'acct-dev' },
    reviewers: [{ approvalStatus: 'APPROVED', user: { name: null, externalId: 'acct-lead' } }],
  } }] }, 'detailed');
  const links = [{ title: 'PR #3', url: 'https://bitbucket.org/ledgerline/payments-core/pull-requests/3', application: '' }];
  const base = {
    issue: { assignee: { accountId: 'acct-dev', displayName: 'Dev Engineer' }, reporter: { accountId: 'acct-lead', displayName: 'Vaibhav Dabhi' } },
    transitions: [], comments: [],
  };
  const dev = resolvePeople(base, mergeDevEvidence(graph, links));
  assert.equal(dev.prs.length, 1);
  assert.equal(dev.prs[0].author, 'Dev Engineer');
  assert.equal(dev.prs[0].reviewers[0].name, 'Vaibhav Dabhi');
});

test('a Teamwork Graph PR with no reviewers is an unreviewed PR, not unknown', () => {
  const graph = normaliseArtifacts({ edges: [{ node: {
    __typename: 'ExternalPullRequest', id: 'ari:pr1', pullRequestId: '1', title: 'PAY-2 hotfix', status: 'OPEN',
    url: 'https://bitbucket.org/{a}/{b}/pull-requests/1', author: { name: 'Vaibhav Dabhi' }, reviewers: null,
  } }] }, 'detailed');
  assert.equal(graph.prs[0].reviewersKnown, true);
  assert.deepEqual(graph.prs[0].reviewers, []);
  const basic = normaliseArtifacts({ edges: [{ node: { __typename: 'ExternalPullRequest', id: 'x', title: 't' } }] }, 'basic');
  assert.equal(basic.prs[0].reviewersKnown, false);
});

test('a transient Teamwork Graph error is retried instead of losing reviewer data', async () => {
  const api = (await import('@forge/api')).default;
  const { fetchDevArtifacts, RETRY_DELAYS_MS } = await import('../src/evidence/twg.js');
  RETRY_DELAYS_MS.splice(0, RETRY_DELAYS_MS.length, 1, 1, 1);
  const original = api.asUser;
  let calls = 0;
  api.asUser = () => ({
    requestTeamworkGraph: async () => {
      calls += 1;
      if (calls === 1) return { errors: [{ message: 'Permission checks are temporarily unavailable. Please retry after a short delay.' }] };
      return { data: { jiraWorkItemDevelopmentArtifacts: { edges: [{ node: {
        __typename: 'ExternalPullRequest', id: 'p', pullRequestId: '1', title: 't', url: 'https://bitbucket.org/a/b/pull-requests/1',
        reviewers: [{ approvalStatus: 'APPROVED', user: { externalId: 'x' } }],
      } }] } } };
    },
  });
  try {
    const dev = await fetchDevArtifacts({ cloudId: 'c', issueId: '1' });
    assert.equal(calls, 2);
    assert.equal(dev.detail, 'detailed');
    assert.equal(dev.prs[0].reviewersKnown, true);
  } finally {
    api.asUser = original;
  }
});

test('a Teamwork Graph outage counts as degraded, missing consent or no PRs does not', async () => {
  const { isDegradedDev } = await import('../src/evidence/twg.js');
  assert.equal(isDegradedDev({ detail: 'basic', note: null }), true);
  assert.equal(isDegradedDev({ detail: 'none', note: 'Teamwork Graph unavailable: Permission checks are temporarily unavailable.' }), true);
  assert.equal(isDegradedDev({ detail: 'detailed', note: null }), false);
  assert.equal(isDegradedDev({ detail: 'none', note: 'Connect development data to read pull requests.' }), false);
  assert.equal(isDegradedDev({ detail: 'none', note: 'Missing site or issue id, so the Teamwork Graph was not queried.' }), false);
});

test('a page published during a Teamwork Graph outage says reviewers were not verified', () => {
  const e = baseEvidence();
  const ok = { ...evaluate(e), issue: e.issue, dev: { ...e.dev, detail: 'detailed', note: null }, generatedAt: '2026-12-16T10:00:00.000Z' };
  assert.ok(!renderEvidencePage(ok, 'https://acme.atlassian.net').includes('could not be verified'));
  const degraded = { ...ok, dev: { ...e.dev, source: 'jira-web-link', detail: 'none', note: 'Teamwork Graph unavailable: busy' } };
  assert.ok(renderEvidencePage(degraded, 'https://acme.atlassian.net').includes('reviewers could not be verified'));
});

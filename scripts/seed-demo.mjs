/*
 * Demo data seeder for the Change Evidence Pack app.
 *
 * Creates a "Payments" (PAY) Jira project with a 2026.12.1 release and five realistic fintech changes.
 * Each change is set up so the app produces a different, explainable result in the demo:
 *
 *   1. Raise daily ACH limit        -> clean change: independent approval, tests, PR, released
 *   2. Card auth timeout hotfix      -> self-approved by the implementer (segregation-of-duties gap)
 *   3. FX rate provider endpoint     -> approved but no PR and no test evidence
 *   4. AML screening for wires       -> still in progress, no approval, no rollback plan
 *   5. Interest accrual rounding     -> "not approved" first, approved later (shows negation handling)
 *
 * It also creates a Confluence space (AUDIT) to publish evidence packs into.
 *
 * Credentials are read from environment variables you set in your own terminal. Nothing is stored.
 *   JIRA_SITE            e.g. your-site.atlassian.net
 *   JIRA_EMAIL           the email you log in to Atlassian with
 *   JIRA_API_TOKEN       an API token from https://id.atlassian.com/manage-profile/security/api-tokens
 *   SECOND_USER_EMAIL    (recommended) a second user on the site who plays the developer.
 *                        Without one, "clean" tickets are left unassigned so the approval still counts
 *                        as independent.
 *
 * Run: node scripts/seed-demo.mjs        (safe to re-run: existing demo tickets are skipped)
 */

const SITE = process.env.JIRA_SITE?.replace(/^https?:\/\//, '').replace(/\/$/, '');
const EMAIL = process.env.JIRA_EMAIL;
const TOKEN = process.env.JIRA_API_TOKEN;
const SECOND_USER_EMAIL = process.env.SECOND_USER_EMAIL;

const PROJECT_KEY = 'PAY';
const PROJECT_NAME = 'Payments';
const RELEASE = '2026.12.1';
const SPACE_KEY = 'AUDIT';
const DEMO_LABEL = 'evidence-demo';
const REPO = 'https://bitbucket.org/ledgerline/payments-core/pull-requests';

if (!SITE || !EMAIL || !TOKEN) {
  console.error('Set JIRA_SITE, JIRA_EMAIL and JIRA_API_TOKEN first (see the comment at the top of this file).');
  process.exit(1);
}

const BASE = `https://${SITE}`;
const AUTH = `Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64')}`;

/** Small wrapper around fetch that throws a readable error on any non-2xx response. */
async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: AUTH, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
}

/** Builds an Atlassian Document Format body from plain lines (one paragraph per line). */
const adf = (...lines) => ({
  type: 'doc',
  version: 1,
  content: lines.map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })),
});

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Demo scenarios ----------

// `implementer` is either 'second' (the second user) or 'me' (you, the token owner).
// Comments are always written by you, who plays the change manager / approver.
const SCENARIOS = [
  {
    summary: 'Raise daily ACH transfer limit for premium accounts',
    priority: 'High',
    implementer: 'second',
    description: [
      'Raise the daily outbound ACH limit for Premium tier accounts from $10,000 to $25,000.',
      'Business driver: premium customers are hitting the limit on payroll days (14 support tickets in November).',
      'Risk: higher fraud exposure per account. Mitigated by the existing velocity rules and step-up MFA above $15,000.',
      'Rollback: set feature flag ach.premium_limit_v2 to false. No data migration.',
    ],
    comments: [
      'Test evidence: unit and regression suites passed (412/412). UAT signed off by Payments Ops on staging.',
      'Approved for release in 2026.12.1. CAB sign-off recorded.',
    ],
    prs: [{ id: 3, title: 'PR #3: PAY-1 Raise premium ACH daily limit behind feature flag' }],
    finalState: 'done',
    expected: 'Audit-ready (or Needs review until Bitbucket reviewer data is connected)',
  },
  {
    summary: 'Hotfix: increase card authorization timeout to 8 seconds',
    priority: 'Highest',
    implementer: 'me',
    description: [
      'Card network latency spikes are causing false declines. Raise the authorization timeout from 5s to 8s.',
      'Risk: slower checkout for a small share of transactions. Rollback: revert config value auth.timeout_ms.',
    ],
    comments: ['Integration tests passed against the network simulator.', 'Approved. Urgent hotfix, shipping tonight.'],
    prs: [{ id: 1, title: 'PR #1: PAY-2 Raise card auth timeout to 8s' }],
    finalState: 'done',
    expected: 'Gaps found: CM-02 self-approval (implementer approved their own change)',
  },
  {
    summary: 'Switch FX rate provider to new v3 endpoint',
    priority: 'Medium',
    implementer: 'second',
    description: [
      'The FX provider is retiring the v2 rates endpoint on Jan 15. Point the rates client at v3.',
      'Impact: all cross-currency transfers read rates from this client. Rollback: switch the base URL back to v2.',
    ],
    comments: ['Approved for 2026.12.1.'],
    prs: [],
    finalState: 'done',
    expected: 'Gaps found: CM-03 no linked PR, CM-05 no test evidence',
  },
  {
    summary: 'Add AML screening for outgoing wires over $10,000',
    priority: 'High',
    implementer: 'second',
    description: [
      'Screen every outgoing wire above $10,000 against the sanctions list before release to the network.',
      'Required by the compliance team after the Q3 regulator review.',
    ],
    comments: [],
    prs: [{ id: 2, title: 'PR #2: PAY-4 Sanctions screening step for large wires' }],
    finalState: 'in-progress',
    expected: 'Gaps found: CM-02 no approval; CM-01 no rollback notes; CM-07 still open',
  },
  {
    summary: 'Fix rounding error in daily interest accrual batch',
    priority: 'High',
    implementer: 'second',
    description: [
      'Daily accrual rounds each day to the cent, which drifts up to $0.04 per account per month.',
      'Fix: accrue at full precision and round once at posting. Risk: posted interest changes by cents.',
      'Rollback: redeploy previous batch version; accruals are recomputed nightly.',
    ],
    comments: [
      'Not approved until Finance confirms the posting change with the ledger team.',
      'Regression tests passed, including 90 days of replayed accrual data.',
      'Finance confirmed. Approved for release.',
    ],
    prs: [{ id: 5, title: 'PR #5: PAY-5 Accrue interest at full precision' }],
    finalState: 'done',
    expected: 'Audit-ready (or Needs review until Bitbucket reviewer data is connected)',
  },
];

// ---------- Setup steps ----------

/**
 * Finds the second (developer) user.
 * Atlassian usually hides email addresses from the API, so searching by email often returns nothing.
 * Fallbacks, in order:
 *   1. SECOND_USER_ACCOUNT_ID if you set it explicitly
 *   2. a user search by email
 *   3. the only other human user who can be assigned work in the PAY project
 */
async function findSecondUser(me) {
  const human = (u) => u.accountType === 'atlassian' && u.active !== false && u.accountId !== me.accountId;

  if (process.env.SECOND_USER_ACCOUNT_ID) {
    return call('GET', `/rest/api/3/user?accountId=${encodeURIComponent(process.env.SECOND_USER_ACCOUNT_ID)}`);
  }
  if (SECOND_USER_EMAIL) {
    const byEmail = (await call('GET', `/rest/api/3/user/search?query=${encodeURIComponent(SECOND_USER_EMAIL)}`)).filter(human);
    if (byEmail.length === 1) return byEmail[0];
  }
  const assignable = (await call('GET', `/rest/api/3/user/assignable/search?project=${PROJECT_KEY}&maxResults=50`)).filter(human);
  if (assignable.length === 1) {
    console.log(`Using ${assignable[0].displayName} as the developer (the only other assignable user).`);
    return assignable[0];
  }
  if (assignable.length > 1) {
    console.warn('Several other users can be assigned work. Set SECOND_USER_ACCOUNT_ID to pick one:');
    for (const u of assignable) console.warn(`  ${u.displayName}  ${u.accountId}`);
  }
  return null;
}

/** On a re-run, makes sure existing demo tickets have the intended implementer. */
async function ensureAssignee(key, accountId) {
  if (!accountId) return;
  const issue = await call('GET', `/rest/api/3/issue/${key}?fields=assignee`);
  if (issue.fields.assignee?.accountId === accountId) return;
  await call('PUT', `/rest/api/3/issue/${key}/assignee`, { accountId });
  console.log(`  ${key}: assigned to the developer account`);
}

async function ensureProject(me) {
  try {
    const existing = await call('GET', `/rest/api/3/project/${PROJECT_KEY}`);
    console.log(`Project ${PROJECT_KEY} already exists, reusing it.`);
    return existing;
  } catch {
    // Not found: create a company-managed Kanban project, which supports fix versions out of the box.
  }
  await call('POST', '/rest/api/3/project', {
    key: PROJECT_KEY,
    name: PROJECT_NAME,
    projectTypeKey: 'software',
    projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-kanban-classic',
    leadAccountId: me.accountId,
    assigneeType: 'UNASSIGNED',
    description: 'Payments platform changes (demo data for the Change Evidence Pack app).',
  });
  console.log(`Created project ${PROJECT_KEY} (${PROJECT_NAME}).`);
  await pause(3000); // give Jira a moment to finish creating boards and workflows
  return call('GET', `/rest/api/3/project/${PROJECT_KEY}`);
}

async function ensureRelease(project) {
  const versions = await call('GET', `/rest/api/3/project/${PROJECT_KEY}/versions`);
  const found = versions.find((v) => v.name === RELEASE);
  if (found) return found;
  const created = await call('POST', '/rest/api/3/version', {
    name: RELEASE,
    projectId: Number(project.id),
    description: 'December release train',
    releaseDate: '2026-12-18',
  });
  console.log(`Created release ${RELEASE}.`);
  return created;
}

async function ensureSpace() {
  try {
    await call('GET', `/wiki/rest/api/space/${SPACE_KEY}`);
    console.log(`Confluence space ${SPACE_KEY} already exists.`);
  } catch {
    try {
      await call('POST', '/wiki/rest/api/space', {
        key: SPACE_KEY,
        name: 'Audit Evidence',
        description: { plain: { value: 'Change evidence packs for auditors.', representation: 'plain' } },
      });
      console.log(`Created Confluence space ${SPACE_KEY} (Audit Evidence).`);
    } catch (error) {
      console.warn(`Could not create Confluence space ${SPACE_KEY}: ${error.message}`);
      console.warn('Create a space named "Audit Evidence" with key AUDIT by hand, then publish into it.');
    }
  }
}

async function existingDemoSummaries() {
  const jql = `project = ${PROJECT_KEY} AND labels = ${DEMO_LABEL}`;
  const data = await call('GET', `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&fields=summary&maxResults=100`);
  return new Map((data.issues || []).map((i) => [i.fields.summary, i.key]));
}

async function issueTypeId(project) {
  const types = project.issueTypes || [];
  const pick = types.find((t) => t.name === 'Story') || types.find((t) => t.name === 'Task') || types.find((t) => !t.subtask);
  if (!pick) throw new Error('Project has no usable issue type.');
  return pick.id;
}

async function transition(key, wantDone) {
  const { transitions } = await call('GET', `/rest/api/3/issue/${key}/transitions`);
  const target = wantDone
    ? transitions.find((t) => t.to?.statusCategory?.key === 'done')
    : transitions.find((t) => t.to?.statusCategory?.key === 'indeterminate');
  if (!target) {
    console.warn(`  ${key}: no ${wantDone ? 'done' : 'in-progress'} transition available`);
    return;
  }
  await call('POST', `/rest/api/3/issue/${key}/transitions`, { transition: { id: target.id } });
}

async function createScenario(s, ctx) {
  const assignee = s.implementer === 'me' ? ctx.me.accountId : ctx.second?.accountId || null;
  const fields = {
    project: { key: PROJECT_KEY },
    issuetype: { id: ctx.issueTypeId },
    summary: s.summary,
    description: adf(...s.description),
    labels: [DEMO_LABEL],
    fixVersions: [{ id: ctx.release.id }],
    assignee: assignee ? { accountId: assignee } : null,
  };

  let created;
  try {
    created = await call('POST', '/rest/api/3/issue', { fields: { ...fields, priority: { name: s.priority } } });
  } catch {
    // Some project configurations hide the priority field on create; retry without it.
    created = await call('POST', '/rest/api/3/issue', { fields });
  }
  const key = created.key;

  // Move to In Progress first so the history shows a realistic flow.
  await transition(key, false);

  for (const pr of s.prs) {
    await call('POST', `/rest/api/3/issue/${key}/remotelink`, {
      globalId: `demo-pr-${pr.id}`,
      object: { url: `${REPO}/${pr.id}`, title: pr.title },
    });
  }

  for (const text of s.comments) {
    await call('POST', `/rest/api/3/issue/${key}/comment`, { body: adf(text) });
    await pause(1200); // keep timestamps distinct and in order
  }

  if (s.finalState === 'done') await transition(key, true);
  return key;
}

// ---------- Main ----------

/** Diagnostic: `node scripts/seed-demo.mjs --list-users` prints the people Jira knows about. */
async function listUsers(me) {
  const users = await call('GET', '/rest/api/3/users/search?maxResults=200');
  const humans = users.filter((u) => u.accountType === 'atlassian');
  let assignable = [];
  try {
    assignable = await call('GET', `/rest/api/3/user/assignable/search?project=${PROJECT_KEY}&maxResults=50`);
  } catch {
    // project may not exist yet
  }
  const canAssign = new Set(assignable.map((u) => u.accountId));
  console.log('Human users on this site:');
  for (const u of humans) {
    const flags = [u.accountId === me.accountId ? 'you' : null, u.active ? 'active' : 'inactive', canAssign.has(u.accountId) ? `assignable in ${PROJECT_KEY}` : `NOT assignable in ${PROJECT_KEY}`];
    console.log(`  ${u.displayName.padEnd(28)} ${u.accountId}  (${flags.filter(Boolean).join(', ')})`);
  }
}

async function main() {
  const me = await call('GET', '/rest/api/3/myself');
  if (process.argv.includes('--list-users')) return listUsers(me);
  console.log(`Seeding demo data on ${SITE}...\n`);
  const project = await ensureProject(me);
  const second = await findSecondUser(me);
  if (!second) console.warn('No second user found; clean tickets will be unassigned.');
  const release = await ensureRelease(project);
  const ctx = { me, second, release, issueTypeId: await issueTypeId(project) };
  const existing = await existingDemoSummaries();

  const results = [];
  for (const s of SCENARIOS) {
    if (existing.has(s.summary)) {
      const key = existing.get(s.summary);
      console.log(`- ${key} already exists: ${s.summary}`);
      await ensureAssignee(key, s.implementer === 'me' ? me.accountId : second?.accountId);
      results.push([key, s]);
      continue;
    }
    const key = await createScenario(s, ctx);
    console.log(`+ ${key} created: ${s.summary}`);
    results.push([key, s]);
  }

  await ensureSpace();

  console.log('\nWhat the app should show:');
  for (const [key, s] of results) console.log(`  ${key}  ${s.expected}`);
  console.log(`\nOpen ${BASE}/browse/${results[0][0]} and click "Change Evidence Pack".`);
  console.log(`Rovo: ask "Which changes in release ${RELEASE} of project ${PROJECT_KEY} are missing approvals?"`);
}

main().catch((error) => {
  console.error(`\nSeeding failed: ${error.message}`);
  process.exit(1);
});

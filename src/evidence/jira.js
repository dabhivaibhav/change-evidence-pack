import api, { route } from '@forge/api';

const ISSUE_FIELDS =
  'summary,status,assignee,reporter,description,issuetype,priority,fixVersions,resolution,resolutiondate,created,updated,issuelinks,labels,project';

async function readJson(response, what) {
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`${what} failed (${response.status}): ${body.slice(0, 300)}`);
  }
  return response.json();
}

/*
 * Reads run as the app ('app') in the issue panel, where Jira's own context already proves the viewer
 * can see the issue, so viewing evidence needs no per-user consent. Rovo actions read as the user
 * ('user'), because the issue key there comes from chat and the user's own permissions must apply.
 * Writes (remote links) always run as the user.
 */
const jira = (as = 'user') => (as === 'app' ? api.asApp() : api.asUser());

export const toUser = (u) => (u ? { accountId: u.accountId || null, displayName: u.displayName || 'Unknown' } : null);

/** Flattens Atlassian Document Format (ADF) into plain text. */
export function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text || '';
  if (node.type === 'hardBreak') return '\n';
  const inner = (node.content || []).map(adfToText).join('');
  const blocks = ['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote', 'tableRow', 'panel'];
  return blocks.includes(node.type) ? `${inner}\n` : inner;
}

async function fetchChangelog(issueKey, as) {
  const histories = [];
  let startAt = 0;
  for (let page = 0; page < 10; page += 1) {
    const data = await readJson(
      await jira(as).requestJira(route`/rest/api/3/issue/${issueKey}/changelog?startAt=${startAt}&maxResults=100`),
      'Read changelog'
    );
    const values = data.values || [];
    histories.push(...values);
    if (data.isLast || values.length === 0) break;
    startAt += values.length;
  }
  return histories;
}

async function fetchComments(issueKey, as) {
  const data = await readJson(
    await jira(as).requestJira(route`/rest/api/3/issue/${issueKey}/comment?maxResults=100&orderBy=created`),
    'Read comments'
  );
  return data.comments || [];
}

async function fetchRemoteLinks(issueKey, as) {
  const data = await readJson(await jira(as).requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`), 'Read remote links');
  return Array.isArray(data) ? data : [];
}

/** Reads an issue plus its history, comments and links, normalised for the control checks. */
export async function fetchIssueEvidence(issueKey, { as = 'user' } = {}) {
  const raw = await readJson(
    await jira(as).requestJira(route`/rest/api/3/issue/${issueKey}?fields=${ISSUE_FIELDS}`),
    `Read issue ${issueKey}`
  );
  const [histories, comments, remoteLinks] = await Promise.all([
    fetchChangelog(issueKey, as),
    fetchComments(issueKey, as),
    fetchRemoteLinks(issueKey, as),
  ]);

  const f = raw.fields || {};
  const issue = {
    id: raw.id,
    key: raw.key,
    summary: f.summary || '',
    issueType: f.issuetype?.name || '',
    priority: f.priority?.name || '',
    status: f.status?.name || '',
    statusCategory: f.status?.statusCategory?.key || '',
    assignee: toUser(f.assignee),
    reporter: toUser(f.reporter),
    created: f.created,
    updated: f.updated,
    resolutionDate: f.resolutiondate || null,
    resolution: f.resolution?.name || null,
    fixVersions: (f.fixVersions || []).map((v) => v.name),
    labels: f.labels || [],
    projectKey: f.project?.key || '',
    descriptionText: adfToText(f.description).trim(),
  };

  const transitions = histories.flatMap((h) =>
    (h.items || [])
      .filter((item) => item.field === 'status')
      .map((item) => ({ at: h.created, by: toUser(h.author), from: item.fromString, to: item.toString }))
  );

  const normalisedComments = comments.map((c) => ({
    id: c.id,
    at: c.created,
    by: toUser(c.author),
    text: adfToText(c.body).trim(),
  }));

  const links = (f.issuelinks || []).map((l) => {
    const other = l.outwardIssue || l.inwardIssue || {};
    return {
      relation: l.outwardIssue ? l.type?.outward : l.type?.inward,
      key: other.key,
      summary: other.fields?.summary || '',
      status: other.fields?.status?.name || '',
    };
  });

  const normalisedRemoteLinks = remoteLinks.map((r) => ({
    title: r.object?.title || r.object?.url || '',
    url: r.object?.url || '',
    application: r.application?.name || '',
  }));

  return { issue, transitions, comments: normalisedComments, links, remoteLinks: normalisedRemoteLinks };
}

const quoteJql = (value) => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** Lists the work items in a release (fix version), up to 50. */
export async function searchReleaseIssues(projectKey, fixVersion) {
  const jql = `project = ${quoteJql(projectKey)} AND fixVersion = ${quoteJql(fixVersion)} ORDER BY key ASC`;
  const data = await readJson(
    await jira().requestJira(route`/rest/api/3/search/jql?jql=${jql}&fields=summary,status&maxResults=50`),
    'Search release issues'
  );
  return (data.issues || []).map((i) => ({ key: i.key, id: i.id, summary: i.fields?.summary || '' }));
}

/** Adds a web link from the Jira issue to the published evidence page. */
export async function addRemoteLink(issueKey, url, title) {
  const response = await jira().requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ globalId: `evidence-pack:${url}`, object: { url, title } }),
  });
  return readJson(response, 'Link evidence page to issue');
}

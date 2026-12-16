import api from '@forge/api';
import { isNeedsAuthentication } from './errors.js';

/*
 * Field names below were checked against the live schema on 2026-12-16 (introspection):
 * - ExternalPullRequest has pullRequestId, repositoryId, lastUpdatedAt, status (enum), author, reviewers.
 * - author / reviewer.user are ThirdPartyUser { name email externalId }. For Bitbucket Cloud `name` and
 *   `email` are usually null, but `externalId` is the person's Atlassian account ID, which is what we
 *   compare on (see resolvePeople in collect.js).
 * - `state` is aliased per type because builds return String and deployments ExternalDeploymentState.
 *
 * Development artifacts (PRs, builds, deployments) come from the Teamwork Graph curated query
 * `jiraWorkItemDevelopmentArtifacts`, which takes the Jira work item ARI.
 * The Teamwork Graph API is in Preview, and the exact fields on external objects may differ from
 * what we ask for in DETAILED_QUERY. If the detailed query is rejected we fall back to BASIC_QUERY,
 * which only asks for fields shown in Atlassian's docs, so the app degrades instead of breaking.
 */
const DETAILED_QUERY = `query evidencePack_devArtifacts($id: ID!) {
  jiraWorkItemDevelopmentArtifacts(id: $id) {
    edges {
      node {
        __typename
        ... on ExternalPullRequest {
          id title displayId pullRequestId status url lastUpdatedAt
          author { name ... on ThirdPartyUser { externalId } }
          reviewers { approvalStatus user { name ... on ThirdPartyUser { externalId } } }
        }
        ... on ExternalBuild { id displayName buildState: state url }
        ... on ExternalDeployment { id displayName deploymentState: state url environment { displayName type } }
      }
    }
  }
}`;

const BASIC_QUERY = `query evidencePack_devArtifactsBasic($id: ID!) {
  jiraWorkItemDevelopmentArtifacts(id: $id) {
    edges {
      node {
        __typename
        ... on ExternalPullRequest { id title displayId pullRequestId status url }
      }
    }
  }
}`;

const TRANSIENT = /temporarily unavailable|retry after|rate limit|too many requests/i;
// Waits between retries of the detailed query (about 5 s in all). The basic query gets one short retry.
// Both together must stay well under Forge's 25 s limit for one resolver call; longer outages are
// covered by the panel re-checking in the background and by publish refusing to use degraded data.
export const RETRY_DELAYS_MS = [500, 1500, 3000];
export const BASIC_RETRY_DELAYS_MS = [1000];

/**
 * True when Teamwork Graph failed for a temporary reason, so the PR data has no reviewers (basic query)
 * or comes only from Jira web links. Missing consent or simply no linked PRs is not degraded.
 */
export const isDegradedDev = (dev) =>
  dev?.detail === 'basic' || (dev?.detail === 'none' && /^Teamwork Graph unavailable/.test(dev?.note || ''));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const empty = (note) => ({ source: 'none', detail: 'none', note, prs: [], builds: [], deployments: [] });

const nameOf = (value) => (value && typeof value === 'object' ? value.name || value.displayName || null : value || null);

export function normaliseArtifacts(connection, detail) {
  const nodes = (connection?.edges || []).map((e) => e?.node).filter(Boolean);
  const prs = [];
  const builds = [];
  const deployments = [];

  for (const node of nodes) {
    switch (node.__typename) {
      case 'ExternalPullRequest': {
        // The detailed query asks for reviewers, so null there means "nobody reviewed it", not "unknown".
        const hasReviewerData = Array.isArray(node.reviewers) || detail === 'detailed';
        prs.push({
          id: node.id,
          number: node.pullRequestId || node.displayId || null,
          title: node.title || (node.displayId ? `PR #${node.displayId}` : 'Pull request'),
          status: node.status || null,
          url: node.url || null,
          updated: node.lastUpdatedAt || null,
          author: nameOf(node.author),
          authorId: node.author?.externalId || null,
          sourceBranch: null,
          destinationBranch: null,
          reviewersKnown: hasReviewerData,
          reviewers: hasReviewerData
            ? (node.reviewers || []).map((r) => ({
                name: nameOf(r.user),
                accountId: r.user?.externalId || null,
                approved: /approved/i.test(String(r.approvalStatus || '')),
              }))
            : [],
          source: 'teamwork-graph',
        });
        break;
      }
      case 'ExternalBuild':
        builds.push({ id: node.id, name: node.displayName || 'Build', state: node.buildState ?? node.state ?? null, url: node.url || null, updated: node.lastUpdated || null });
        break;
      case 'ExternalDeployment':
        deployments.push({
          id: node.id,
          name: node.displayName || 'Deployment',
          state: node.deploymentState ?? node.state ?? null,
          url: node.url || null,
          updated: node.lastUpdated || null,
          environment: node.environment?.displayName || null,
          environmentType: node.environment?.type || null,
        });
        break;
      default:
        break;
    }
  }
  return { source: 'teamwork-graph', detail, note: null, prs, builds, deployments };
}

/**
 * Fetches PRs, builds and deployments linked to a Jira work item from the Teamwork Graph.
 * Teamwork Graph only works as the user, so it needs that user's consent. With optionalConsent the
 * missing consent is reported (needsConsent) instead of thrown, so the rest of the pack still loads;
 * without it the error reaches Forge, which then shows its consent prompt.
 */
export async function fetchDevArtifacts({ cloudId, issueId, optionalConsent = false }) {
  if (!cloudId || !issueId) return empty('Missing site or issue id, so the Teamwork Graph was not queried.');
  const client = api.asUser();
  if (typeof client.requestTeamworkGraph !== 'function') {
    return empty('This @forge/api version has no Teamwork Graph client.');
  }

  const ari = `ari:cloud:jira:${cloudId}:issue/${issueId}`;
  let lastError = null;
  for (const [detail, query] of [['detailed', DETAILED_QUERY], ['basic', BASIC_QUERY]]) {
    try {
      // Teamwork Graph sometimes answers "Permission checks are temporarily unavailable. Please retry
      // after a short delay", especially when a release audit asks for several tickets at once. Retry
      // that before falling back to the basic query, which would lose the reviewer data.
      for (let attempt = 0; ; attempt += 1) {
        const response = await client.requestTeamworkGraph(query, { id: ari });
        const body = typeof response?.json === 'function' ? await response.json() : response;
        const connection = body?.data?.jiraWorkItemDevelopmentArtifacts;
        if (connection) return normaliseArtifacts(connection, detail);
        lastError = (body?.errors || []).map((e) => e.message).join('; ') || 'Empty Teamwork Graph response';
        const delays = detail === 'detailed' ? RETRY_DELAYS_MS : BASIC_RETRY_DELAYS_MS;
        if (!TRANSIENT.test(lastError) || attempt >= delays.length) break;
        await sleep(delays[attempt]);
      }
      console.warn(`Teamwork Graph ${detail} query failed: ${lastError}`);
    } catch (error) {
      if (isNeedsAuthentication(error)) {
        if (!optionalConsent) throw error;
        return { ...empty('Connect development data to read pull requests, builds and deployments from the Teamwork Graph.'), needsConsent: true };
      }
      lastError = error.message;
      console.warn(`Teamwork Graph ${detail} query threw: ${lastError}`);
    }
  }
  return empty(`Teamwork Graph unavailable: ${lastError}`);
}

const PR_URL = /\/(pull-requests?|pull|merge_requests)\/\d+/i;

/** Treats Jira web links that point at a PR as PR evidence (reviewer data unknown). */
export function prsFromRemoteLinks(remoteLinks) {
  return remoteLinks
    .filter((l) => PR_URL.test(l.url))
    .map((l) => ({
      id: l.url,
      title: l.title || l.url,
      status: null,
      url: l.url,
      updated: null,
      author: null,
      sourceBranch: null,
      destinationBranch: null,
      reviewersKnown: false,
      reviewers: [],
      source: 'jira-web-link',
    }));
}

const PR_NUMBER = /\/(?:pull-requests?|pull|merge_requests)\/(\d+)/i;
const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};
// Teamwork Graph URLs use internal IDs (bitbucket.org/{uuid}/{uuid}/pull-requests/3) while people paste
// readable ones (bitbucket.org/team/repo/pull-requests/3), so match on host + PR number as well as URL.
const prKey = (url, number) => {
  const n = number || (PR_NUMBER.exec(url || '') || [])[1];
  const host = hostOf(url);
  return n && host ? `${host}#${n}` : null;
};

export function mergeDevEvidence(graph, remoteLinks) {
  const linked = prsFromRemoteLinks(remoteLinks);
  const known = new Set(graph.prs.map((p) => p.url).filter(Boolean));
  const knownKeys = new Set(graph.prs.map((p) => prKey(p.url, p.number)).filter(Boolean));
  const extra = linked.filter((p) => !known.has(p.url) && !knownKeys.has(prKey(p.url)));
  const prs = [...graph.prs, ...extra];
  // Label where the PR evidence actually came from, so the UI and the Confluence page are honest about it.
  let source = graph.source;
  if (extra.length && graph.prs.length === 0) source = 'jira-web-link';
  else if (extra.length && graph.prs.length > 0) source = 'teamwork-graph+jira-web-link';
  return { ...graph, source, prs };
}

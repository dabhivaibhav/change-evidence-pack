import Resolver from '@forge/resolver';
import { buildEvidencePack, summariseForAgent, auditRelease } from './evidence/collect.js';
import { listSpaces, publishEvidencePage } from './evidence/confluence.js';
import { addRemoteLink, fetchIssueEvidence } from './evidence/jira.js';
import { fetchDevArtifacts, isDegradedDev } from './evidence/twg.js';
import { rethrowIfNeedsAuthentication } from './evidence/errors.js';

const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

const originOf = (url) => {
  try {
    return url ? new URL(url).origin : null;
  } catch {
    return null;
  }
};

/** Publishes the pack to Confluence and links the page back to the Jira issue. */
async function publish(pack, { spaceKey, siteUrl }) {
  const page = await publishEvidencePage(pack, { spaceKey, siteUrl });
  try {
    await addRemoteLink(pack.issue.key, page.url, `Change evidence pack (${pack.generatedAt.slice(0, 10)})`);
  } catch (error) {
    console.warn(`Page created but could not link it to ${pack.issue.key}: ${error.message}`);
  }
  return page;
}

// ---------- Jira issue panel (UI Kit) ----------

const resolver = new Resolver();

const safe = (fn) => async (req) => {
  try {
    return { ok: true, ...(await fn(req)) };
  } catch (error) {
    rethrowIfNeedsAuthentication(error);
    console.error(error);
    return { ok: false, error: error.message };
  }
};

const panelArgs = ({ context }) => ({
  issueKey: context.extension?.issue?.key,
  cloudId: context.cloudId,
  siteUrl: context.siteUrl || null,
});

resolver.define(
  'getEvidence',
  safe(async (req) => ({ pack: await buildEvidencePack({ ...panelArgs(req), as: 'app' }) }))
);

// Runs the Teamwork Graph query as the user without swallowing missing consent, so Forge shows its
// "Allow access" prompt. Called only when the user clicks "Connect development data".
resolver.define(
  'connectDevData',
  safe(async (req) => {
    const { issueKey, cloudId } = panelArgs(req);
    const base = await fetchIssueEvidence(issueKey, { as: 'app' });
    const graph = await fetchDevArtifacts({ cloudId, issueId: base.issue.id });
    return { connected: !graph.needsConsent };
  })
);

resolver.define(
  'listSpaces',
  safe(async () => ({ spaces: await listSpaces() }))
);

resolver.define(
  'publish',
  safe(async (req) => {
    const { issueKey, cloudId, siteUrl } = panelArgs(req);
    const spaceKey = req.payload?.spaceKey;
    if (!spaceKey) throw new Error('Choose a Confluence space first.');
    const pack = await buildEvidencePack({ issueKey, cloudId, as: 'app' });
    // Never publish weaker evidence than the panel shows without saying so: if Teamwork Graph had a
    // temporary outage, report it and let the panel retry, or publish only when the user chooses to.
    if (isDegradedDev(pack.dev) && !req.payload?.allowDegraded) return { degraded: true };
    return { page: await publish(pack, { spaceKey, siteUrl }) };
  })
);

export const handler = resolver.getDefinitions();

// ---------- Rovo actions ----------

function actionIssueKey(payload) {
  const raw = (payload?.issueKey || payload?.context?.jira?.issueKey || '').toString().trim().toUpperCase();
  if (!ISSUE_KEY.test(raw)) {
    throw new Error('I need a Jira issue key such as PAY-142, or open the issue and ask again.');
  }
  return raw;
}

const actionCloudId = (payload, context) => payload?.context?.cloudId || context?.cloudId;
const actionSiteUrl = (payload) => originOf(payload?.context?.jira?.url);

export async function collectEvidenceAction(payload, context) {
  try {
    const pack = await buildEvidencePack({ issueKey: actionIssueKey(payload), cloudId: actionCloudId(payload, context) });
    return summariseForAgent(pack);
  } catch (error) {
    rethrowIfNeedsAuthentication(error);
    return { error: error.message };
  }
}

export async function auditReleaseAction(payload, context) {
  try {
    const projectKey = String(payload?.projectKey || payload?.context?.jira?.projectKey || '').trim().toUpperCase();
    const fixVersion = String(payload?.fixVersion || '').trim();
    if (!projectKey || !fixVersion) return { error: 'I need both a project key and a fix version name.' };
    return await auditRelease({ projectKey, fixVersion, cloudId: actionCloudId(payload, context) });
  } catch (error) {
    rethrowIfNeedsAuthentication(error);
    return { error: error.message };
  }
}

export async function publishEvidenceAction(payload, context) {
  try {
    const spaceKey = String(payload?.spaceKey || '').trim();
    if (!spaceKey) return { error: 'I need the key of the Confluence space to publish in.' };
    const pack = await buildEvidencePack({ issueKey: actionIssueKey(payload), cloudId: actionCloudId(payload, context) });
    if (isDegradedDev(pack.dev)) {
      return {
        error: 'Teamwork Graph is temporarily unavailable, so pull request reviewers cannot be verified. ' +
          'Nothing was published. Ask again in a minute.',
      };
    }
    const page = await publish(pack, { spaceKey, siteUrl: actionSiteUrl(payload) });
    return { verdict: pack.verdict, pageTitle: page.title, pageUrl: page.url };
  } catch (error) {
    rethrowIfNeedsAuthentication(error);
    return { error: error.message };
  }
}

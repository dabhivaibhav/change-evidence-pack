import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  DynamicTable,
  Heading,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

// Must match the rovo:agent module in manifest.yml.
const AGENT = { type: 'forge', agentName: 'Change Evidence Auditor', agentKey: 'change-evidence-auditor' };

/**
 * Opens Rovo chat with this app's agent selected and a question about the current ticket pre-filled.
 * Hidden only when Rovo reports it is switched off; any error is shown so it can be fixed.
 */
function AskAuditorButton({ issueKey }) {
  const [enabled, setEnabled] = useState(null);
  const [problem, setProblem] = useState(null);

  useEffect(() => {
    rovo
      .isEnabled()
      .then((on) => setEnabled(on !== false))
      .catch((error) => {
        console.warn('rovo.isEnabled failed', error);
        setEnabled(true);
      });
  }, []);

  const ask = async () => {
    setProblem(null);
    try {
      await rovo.open({ ...AGENT, prompt: `Is ${issueKey} audit-ready? List each gap and how to fix it.` });
    } catch (error) {
      setProblem(error?.message || String(error));
    }
  };

  if (enabled === false) return <Text>Rovo is not enabled on this site.</Text>;
  return (
    <>
      <Button onClick={ask}>Ask the Change Evidence Auditor</Button>
      {problem ? <Text>{`Could not open Rovo: ${problem}`}</Text> : null}
    </>
  );
}

const CONTROL_LOZENGE = {
  pass: { appearance: 'success', label: 'Pass' },
  warn: { appearance: 'moved', label: 'Review' },
  fail: { appearance: 'removed', label: 'Gap' },
  na: { appearance: 'default', label: 'N/A' },
};

const VERDICT = {
  AUDIT_READY: { appearance: 'success', title: 'Audit-ready', body: 'Every control has evidence. You can hand this change to an auditor.' },
  NEEDS_REVIEW: { appearance: 'warning', title: 'Needs review', body: 'No hard gaps, but some evidence is weak or unverifiable.' },
  GAPS_FOUND: { appearance: 'error', title: 'Gaps found', body: 'An auditor would flag this change. Fix the gaps below before release.' },
};

const SOURCE_LABEL = {
  'teamwork-graph': 'Teamwork Graph',
  'jira-web-link': 'Jira web links',
  'teamwork-graph+jira-web-link': 'Teamwork Graph and Jira web links',
  none: 'none found',
};

const fmt = (iso) => (iso ? iso.replace('T', ' ').slice(0, 16) : '');

function ControlsTable({ controls }) {
  return (
    <DynamicTable
      head={{
        cells: [
          { key: 'id', content: 'Control' },
          { key: 'result', content: 'Result' },
          { key: 'finding', content: 'Finding' },
        ],
      }}
      rows={controls.map((c) => ({
        key: c.id,
        cells: [
          { key: 'id', content: `${c.id} ${c.name}` },
          {
            key: 'result',
            content: <Lozenge appearance={CONTROL_LOZENGE[c.status].appearance}>{CONTROL_LOZENGE[c.status].label}</Lozenge>,
          },
          { key: 'finding', content: c.evidence.length ? `${c.detail} ${c.evidence[0]}` : c.detail },
        ],
      }))}
    />
  );
}

/** Shown when Teamwork Graph needs the user's consent; the rest of the pack is already loaded. */
function ConnectDevData({ onConnected }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const connect = async () => {
    setBusy(true);
    setError(null);
    const res = await invoke('connectDevData');
    setBusy(false);
    if (res.ok) onConnected();
    else setError(res.error);
  };
  return (
    <SectionMessage appearance="information" title="Development data not connected">
      <Text>Allow access to read pull requests, builds and deployments from the Teamwork Graph. Pull requests linked as Jira web links are already included.</Text>
      <Button onClick={connect} isDisabled={busy}>{busy ? 'Connecting…' : 'Connect development data'}</Button>
      {error ? <Text>{error}</Text> : null}
    </SectionMessage>
  );
}

function PullRequests({ prs }) {
  if (!prs.length) return <Text>No pull requests linked.</Text>;
  return (
    <DynamicTable
      head={{
        cells: [
          { key: 'pr', content: 'Pull request' },
          { key: 'author', content: 'Author' },
          { key: 'reviewers', content: 'Reviewers' },
        ],
      }}
      rows={prs.map((p) => ({
        key: p.id,
        cells: [
          {
            key: 'pr',
            content: (
              <Inline space="space.050" alignBlock="center">
                {p.url ? <Link href={p.url} openNewTab>{p.title}</Link> : <Text>{p.title}</Text>}
                {/declined|rejected|abandoned|superseded/i.test(p.status || '') ? <Lozenge>Declined, ignored</Lozenge> : null}
              </Inline>
            ),
          },
          { key: 'author', content: p.author || 'Unknown' },
          {
            key: 'reviewers',
            content: p.reviewersKnown
              ? p.reviewers.map((r) => `${r.name}${r.approved ? ' ✓' : ''}`).join(', ') || 'None'
              : 'Unknown',
          },
        ],
      }))}
    />
  );
}

function Timeline({ events }) {
  if (!events.length) return null;
  return (
    <DynamicTable
      rowsPerPage={8}
      head={{
        cells: [
          { key: 'at', content: 'Time (UTC)' },
          { key: 'what', content: 'Event' },
          { key: 'who', content: 'Who' },
        ],
      }}
      rows={events.map((e, i) => ({
        key: `${i}`,
        cells: [
          { key: 'at', content: fmt(e.at) },
          { key: 'what', content: e.what },
          { key: 'who', content: e.who || '' },
        ],
      }))}
    />
  );
}

/**
 * Publishing writes to Confluence as the user, so it may need their consent. Spaces load only once the
 * user starts publishing, which keeps the evidence view itself free of any consent prompt.
 */
const PUBLISH_RETRY_DELAYS_MS = [3000, 6000];

function PublishBar() {
  const [started, setStarted] = useState(false);
  const [spaces, setSpaces] = useState(null);
  const [space, setSpace] = useState(null);
  const [state, setState] = useState({ busy: false, page: null, error: null });

  useEffect(() => {
    if (!started) return;
    invoke('listSpaces').then((res) => setSpaces(res.ok ? res.spaces : []));
  }, [started]);

  // The server refuses to publish while Teamwork Graph has a temporary outage (degraded), so the page
  // never shows weaker evidence than the panel. Retry a few times, then let the user decide.
  const publish = async (allowDegraded = false) => {
    setState({ busy: true, page: null, error: null, degraded: false, waiting: false });
    let res = await invoke('publish', { spaceKey: space.value, allowDegraded });
    for (const delayMs of PUBLISH_RETRY_DELAYS_MS) {
      if (!(res.ok && res.degraded)) break;
      setState({ busy: true, page: null, error: null, degraded: false, waiting: true });
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      res = await invoke('publish', { spaceKey: space.value });
    }
    setState({
      busy: false,
      waiting: false,
      degraded: Boolean(res.ok && res.degraded),
      page: res.ok && res.page ? res.page : null,
      error: res.ok ? null : res.error,
    });
  };

  if (!started) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Button onClick={() => setStarted(true)}>Publish to Confluence…</Button>
        <Text>Creates a dated evidence page and links it to this ticket.</Text>
      </Inline>
    );
  }
  if (spaces === null) return <Spinner label="Loading Confluence spaces" />;
  if (!spaces.length) return <Text>No Confluence spaces available. Install the app on Confluence to publish evidence pages.</Text>;

  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center">
        <Box xcss={{ width: '240px' }}>
          <Select
            placeholder="Confluence space"
            options={spaces.map((s) => ({ label: `${s.name} (${s.key})`, value: s.key }))}
            value={space}
            onChange={setSpace}
          />
        </Box>
        <Button appearance="primary" isDisabled={!space || state.busy} onClick={() => publish(false)}>
          {state.busy ? 'Publishing…' : 'Publish evidence pack'}
        </Button>
      </Inline>
      {state.waiting && (
        <Text>Teamwork Graph is briefly unavailable. Retrying so the page includes reviewer data…</Text>
      )}
      {state.degraded && (
        <SectionMessage appearance="warning" title="Reviewer data is temporarily unavailable">
          <Text>
            Teamwork Graph did not answer, so pull request reviewers cannot be verified right now. Try again in a
            minute, or publish now and the page will say that reviewers were not verified.
          </Text>
          <Inline space="space.100">
            <Button onClick={() => publish(false)}>Try again</Button>
            <Button appearance="subtle" onClick={() => publish(true)}>Publish without reviewer data</Button>
          </Inline>
        </SectionMessage>
      )}
      {state.page && (
        <SectionMessage appearance="success" title="Evidence page published">
          <Link href={state.page.url} openNewTab>{state.page.title}</Link>
        </SectionMessage>
      )}
      {state.error && (
        <SectionMessage appearance="error" title="Could not publish">
          <Text>{state.error}</Text>
        </SectionMessage>
      )}
    </Stack>
  );
}

const AUTO_RECHECK_DELAYS_MS = [2000, 5000, 10000];

// True when Teamwork Graph answered only the basic query (no reviewers) or not at all because of a
// temporary error, rather than because consent or data is missing.
const isDegraded = (pack) =>
  pack?.dev?.detail === 'basic' ||
  (pack?.dev?.detail === 'none' && /^Teamwork Graph unavailable/.test(pack?.dev?.note || ''));

const App = () => {
  const [pack, setPack] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  const [refreshing, setRefreshing] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    const res = await invoke('getEvidence');
    if (res.ok) setPack(res.pack);
    else setError(res.error);
    setLoading(false);
    if (res.ok && isDegraded(res.pack)) refreshInBackground();
  };

  // Teamwork Graph sometimes reports "Permission checks are temporarily unavailable" for longer than the
  // server-side retries wait, and the pack then falls back to PR data without reviewers. Keep showing that
  // result, and quietly re-check a couple of times so the reviewer data fills in on its own.
  const refreshInBackground = async () => {
    setRefreshing(true);
    for (const delayMs of AUTO_RECHECK_DELAYS_MS) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      const res = await invoke('getEvidence');
      if (res.ok) {
        setPack(res.pack);
        if (!isDegraded(res.pack)) break;
      }
    }
    setRefreshing(false);
  };

  useEffect(() => {
    load();
  }, []);

  if (loading) return <Spinner label="Collecting change evidence" />;
  if (error) {
    return (
      <SectionMessage appearance="error" title="Could not collect evidence">
        <Text>{error}</Text>
        <Button onClick={load}>Try again</Button>
      </SectionMessage>
    );
  }

  const verdict = VERDICT[pack.verdict];
  return (
    <Stack space="space.200">
      <SectionMessage appearance={verdict.appearance} title={verdict.title}>
        <Text>{verdict.body}</Text>
        <Text>
          {`${pack.counts.pass || 0} pass · ${pack.counts.warn || 0} review · ${pack.counts.fail || 0} gaps · dev data from ${SOURCE_LABEL[pack.dev.source]}`}
        </Text>
      </SectionMessage>
      {refreshing ? (
        <Inline space="space.100" alignBlock="center">
          <Spinner size="small" label="Re-checking reviewer data" />
          <Text>Teamwork Graph was briefly unavailable. Re-checking reviewer data…</Text>
        </Inline>
      ) : null}

      <Heading size="small">Controls</Heading>
      <ControlsTable controls={pack.controls} />

      <Heading size="small">Pull requests</Heading>
      {pack.dev.needsConsent ? <ConnectDevData onConnected={load} /> : null}
      <PullRequests prs={pack.dev.prs} />

      <Heading size="small">Audit trail</Heading>
      <Timeline events={pack.timeline} />

      <Heading size="small">Evidence pack</Heading>
      <PublishBar />

      <Inline space="space.100" alignBlock="center">
        <AskAuditorButton issueKey={pack.issue.key} />
        <Button appearance="subtle" onClick={load}>Re-check</Button>
        <Text>{`Checked ${fmt(pack.generatedAt)} UTC`}</Text>
      </Inline>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

# Change Evidence Pack: Privacy Policy

Last updated: December 16, 2026

Change Evidence Pack is an Atlassian Forge app that checks Jira work items against change-management audit controls and, on request, publishes an evidence page to Confluence.

## What data the app reads

When a user opens a Jira work item or asks the Change Evidence Auditor agent, the app reads, on that user's site only:
- the work item, its history, comments, web links and release (fix version);
- pull requests, reviewers, builds and deployments linked to it through the Atlassian Teamwork Graph;
- the list of Confluence spaces, so the user can choose where to publish.

## What data the app stores

None. The app has no database and no storage. It computes the result each time it runs and does not keep copies of any data, including user account IDs or names.

## What data the app writes

Only when a user clicks **Publish** or asks the agent to publish, the app creates a Confluence page in the space the user chose and adds a link to it on the Jira work item. That page lives in the customer's own Confluence site and is controlled by the customer.

## Where the data goes

Nowhere outside Atlassian. The app runs entirely on Atlassian's Forge platform, makes no calls to external servers, and shares no data with third parties. It does not use analytics or tracking.

## Contact

Questions about this policy: https://www.linkedin.com/in/vaibhav-dabhi

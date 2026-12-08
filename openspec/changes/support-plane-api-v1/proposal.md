## Why

A self-hosted Plane Community Edition server serves only `/api/v1`: `users/me`, the project list and per-project issues. Every call the plugin made was `/api/v2`, so such a server answered 404 on the first request and the panel said the server is not supported (#92). Community Edition is the most common self-hosted install, and its v1 API carries everything the plugin reads.

## What Changes

- A connect probes `users/me` on v2 and falls back to v1 when that path is a 404; the flavor that answered is saved with the connection and used for every later request.
- On v1, the list is read project by project (v1 has no workspace-wide work items) and filtered and sorted on the client: v1 ignores `assignee_id`, `state_group__in` and `order_by`, leaving the totals unchanged.
- A v1 issue row is mapped into the v2 shape the rest of the plugin reads: `project_id` from `project`, `identifier` composed from the project's `identifier` and `sequence_id`.
- An item opens by key from the workspace route; a project-scoped v1 route takes only the item's UUID.
- A server that answers neither flavor shows "this server is not supported", as before.

Out of scope: writes of any kind (the plugin is read-only), and `expand=parent` on v1, which the server does not implement: a v1 item has no parent in the ticket block.

## Capabilities

### New Capabilities

### Modified Capabilities

- `plane-work-items`: connecting accepts a server that serves only v1, and the list reads it per project with client-side filtering.

## Impact

- `src/plane/http.ts`: `ApiFlavor` and the connection's optional `flavor`.
- `src/plane/api.ts`: the flavor probe in `me()`, a v1 branch for the list and for both detail routes, and the v1 → v2 row mapping.
- `src/connection.ts`: the flavor is saved in the connection record and restored on load; the unsupported-server message covers both flavors.
- `src/plane/api.test.ts`: v1 fixtures for the list, paging, both detail routes and the flavor probe.
- `README.md`, `orca-plugin.json`: the supported servers are v2 or v1.

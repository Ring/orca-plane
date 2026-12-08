# Tasks

## 1. Flavor at connect

- [x] 1.1 Add `ApiFlavor` (`'v2' | 'v1'`) and the connection's optional `flavor` to `src/plane/http.ts`; keep every v2 call unchanged when it is absent. Verify: `src/plane/http.test.ts` passes untouched.
- [x] 1.2 `me()` probes `/api/v2/users/me/`, then `/api/v1/users/me/` on a route-not-found 404, and reports the flavor it used; 404 on both is `unsupported_server`. Verify: "me() reads id and display name; 404 on v2 falls back to v1, 404 on both is unsupported".
- [x] 1.3 Save the flavor in the connection record, restore it on load (a record written before this change is v2), and pass it to the first list read. Verify: `src/connection.ts` carries `flavor` through `connect` and `load`; `src/panel.test.tsx` still covers every connect error.

## 2. Reads on v1

- [x] 2.1 List: read the workspace's projects, then each project's issues with cursor pages; filter `state.group` and assignee on the client and sort by `updated_at`, since v1 ignores those parameters. Verify: "v1 reads every project, filters on the client and composes the key", "v1 walks issue pages with the cursor and sorts newest first".
- [x] 2.2 Map a v1 row into the v2 shape (`project_id`, composed `identifier`); a row whose key cannot be composed is skipped. Verify: covered by 2.1's expectations `[['WEB-68', 'p1'], ['OPS-7', 'p2']]`.
- [x] 2.3 Detail: a UUID goes to the project-scoped v1 route, a key to the workspace route; `expand` names `project`, because a v1 row has no identifier of its own. Verify: "v1 detail by key asks the workspace route and expands the project", "v1 detail by project takes a UUID and falls back to the key route otherwise".
- [x] 2.4 Failure shape keeps the v2 rules: the first page failing throws, a later page or project keeps what was read and reports partial. Verify: "v1 with no readable page throws unsupported, a bad later page is partial".

## 3. Docs

- [x] 3.1 README and `orca-plugin.json`: supported servers are API v2 or v1, with the Community Edition note about per-project reads and client-side filtering.
- [ ] 3.2 Live check against a Community Edition server (`v1.5.1`): connect, list, open an item by key and by pasted URL. Verify: the panel shows the items and `bin/check` exits 0 on a machine with the `orca` CLI.

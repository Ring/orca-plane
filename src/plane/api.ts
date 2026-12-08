// Plane API calls the plugin makes. Read-only, in two flavors: v2 wherever the server serves it,
// v1 for self-hosted servers that never got v2 (Community Edition serves only /api/v1).
import { type ApiFlavor, type Conn, PlaneError, planeGet } from './http'

export const PER_PAGE = 200
export const MAX_PAGES = 5
/** v1 has no workspace-wide list: beyond this many projects the list is partial. */
export const MAX_PROJECTS = 25

const LIST_FILTERS = {
  state_group__in: 'backlog,unstarted,started',
  expand: 'state,assignees,labels',
  order_by: '-updated_at',
  paginate: 'cursor',
  per_page: String(PER_PAGE)
}

/** One item also gets its parent (design A5 of agent-item-context); list rows do not need it. */
const DETAIL_EXPAND = `${LIST_FILTERS.expand},parent`
/** v1 rows carry no identifier and v1 does not expand a parent: the project is what it can expand. */
const V1_DETAIL_EXPAND = `${LIST_FILTERS.expand},project`
/** v1 ignores the state filter, so the groups are checked here. */
const OPEN_GROUPS = new Set(['backlog', 'unstarted', 'started'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const flavorOf = (conn: Conn): ApiFlavor => conn.flavor ?? 'v2'
const enc = (value: string): string => encodeURIComponent(value)
const str = (value: unknown): string => (typeof value === 'string' ? value : '')

export type Me = { id: string; displayName: string; flavor: ApiFlavor }

/**
 * Reads the signed-in user and which API flavor answers: `users/me` needs no workspace, so a 404
 * on the v2 path means this server has no v2 at all and v1 is the next thing to ask.
 */
export async function me(conn: Conn, signal?: AbortSignal): Promise<Me> {
  const v2 = await readMe(conn, '/api/v2/users/me/', signal)
  if (v2) return { ...v2, flavor: 'v2' }
  const v1 = await readMe(conn, '/api/v1/users/me/', signal)
  if (v1) return { ...v1, flavor: 'v1' }
  throw new PlaneError('unsupported_server', 'This server serves neither Plane API v2 nor v1.', 404)
}

type User = { id: string; displayName: string }

/** null: this path has no `users/me`, which is what a missing API version looks like. */
async function readMe(conn: Conn, path: string, signal?: AbortSignal): Promise<User | null> {
  let body: unknown
  try {
    body = await planeGet(conn, path, { signal })
  } catch (error) {
    if (error instanceof PlaneError && error.kind === 'not_found') return null
    throw error
  }
  const record = (body ?? {}) as Record<string, unknown>
  if (typeof record.id !== 'string') throw new PlaneError('bad_response', 'Plane sent no user id.')
  const name = record.display_name ?? record.email
  return { id: record.id, displayName: typeof name === 'string' ? name : record.id }
}

export type ListResult = {
  rows: unknown[]
  completeness: 'complete' | 'partial'
  /** Why the list is partial when a page failed or paging broke. */
  error?: string
}

export type ListOptions = { signal?: AbortSignal; deadline?: number; maxPages?: number }

export function listMyOpenItems(
  conn: Conn,
  slug: string,
  userId: string,
  options: ListOptions = {}
): Promise<ListResult> {
  return flavorOf(conn) === 'v1'
    ? listMyOpenItemsV1(conn, slug, userId, options)
    : listMyOpenItemsV2(conn, slug, userId, options)
}

/** Walks cursor pages, repeating every filter on each: a cursor encodes only the position. */
async function listMyOpenItemsV2(
  conn: Conn,
  slug: string,
  userId: string,
  options: ListOptions
): Promise<ListResult> {
  const path = `/api/v2/workspaces/${enc(slug)}/work-items/`
  const rows: unknown[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < (options.maxPages ?? MAX_PAGES); page++) {
    let body: Record<string, unknown>
    try {
      const query = { assignee_id: userId, ...LIST_FILTERS, ...(cursor ? { cursor } : {}) }
      body = ((await planeGet(conn, path, { query, signal: options.signal, deadline: options.deadline })) ??
        {}) as Record<string, unknown>
    } catch (error) {
      // Page 1 failing is the caller's error; a later page keeps what loaded.
      if (page === 0 || !(error instanceof PlaneError)) throw error
      return { rows, completeness: 'partial', error: error.message }
    }
    if (!Array.isArray(body.data)) {
      if (page === 0) throw new PlaneError('unsupported_server', 'The server did not answer as Plane API v2.')
      return { rows, completeness: 'partial', error: 'Plane sent a malformed page.' }
    }
    rows.push(...body.data)
    if (body.has_more !== true) return { rows, completeness: 'complete' }
    const next = body.next_cursor
    if (typeof next !== 'string' || !next || seen.has(next)) {
      return { rows, completeness: 'partial', error: 'Plane sent a repeated or malformed page cursor.' }
    }
    seen.add(next)
    cursor = next
  }
  return { rows, completeness: 'partial', error: `More than ${rows.length} items: only the newest are shown.` }
}

/**
 * v1 answers issues per project only, and it ignores `assignee_id`, `state_group__in` and
 * `order_by` (checked against a 1.5.x server: the parameters change nothing), so the rows are
 * filtered and sorted here. The project list is also the only source of a row's key prefix.
 */
async function listMyOpenItemsV1(
  conn: Conn,
  slug: string,
  userId: string,
  options: ListOptions
): Promise<ListResult> {
  const maxPages = options.maxPages ?? MAX_PAGES
  const projects = await v1Projects(conn, slug, options)
  const rows: unknown[] = []
  let truncated = projects.length > MAX_PROJECTS ? `More than ${MAX_PROJECTS} projects: only the first are read.` : ''
  for (const [index, project] of projects.slice(0, MAX_PROJECTS).entries()) {
    const seen = new Set<string>()
    let cursor: string | undefined
    for (let page = 0; page < maxPages; page++) {
      let body: Record<string, unknown>
      try {
        body = ((await planeGet(conn, `/api/v1/workspaces/${enc(slug)}/projects/${enc(project.id)}/issues/`, {
          query: {
            expand: LIST_FILTERS.expand,
            paginate: 'cursor',
            per_page: String(PER_PAGE),
            ...(cursor ? { cursor } : {})
          },
          signal: options.signal,
          deadline: options.deadline
        })) ?? {}) as Record<string, unknown>
      } catch (error) {
        // The first page of the first project is the caller's error; anything later keeps what loaded.
        if (index === 0 && page === 0) throw error
        return { rows, completeness: 'partial', error: error instanceof PlaneError ? error.message : 'A page failed.' }
      }
      if (!Array.isArray(body.results)) {
        if (index === 0 && page === 0) {
          throw new PlaneError('unsupported_server', 'The server did not answer as Plane API v1.')
        }
        return { rows, completeness: 'partial', error: 'Plane sent a malformed page.' }
      }
      for (const raw of body.results) {
        const row = fromV1(raw, project.identifier)
        if (row && isMineAndOpen(row, userId)) rows.push(row)
      }
      if (body.next_page_results !== true) break
      const next = body.next_cursor
      if (typeof next !== 'string' || !next || seen.has(next)) {
        return { rows, completeness: 'partial', error: 'Plane sent a repeated or malformed page cursor.' }
      }
      seen.add(next)
      cursor = next
      if (page === maxPages - 1) truncated = `More than ${rows.length} items: only the newest are shown.`
    }
  }
  rows.sort(byUpdatedDesc)
  return truncated ? { rows, completeness: 'partial', error: truncated } : { rows, completeness: 'complete' }
}

type V1Project = { id: string; identifier: string }

/** Every project of the workspace, with the identifier a v1 issue row does not carry. */
async function v1Projects(conn: Conn, slug: string, options: ListOptions): Promise<V1Project[]> {
  const body = ((await planeGet(conn, `/api/v1/workspaces/${enc(slug)}/projects/`, {
    query: { per_page: String(PER_PAGE), paginate: 'cursor' },
    signal: options.signal,
    deadline: options.deadline
  })) ?? {}) as Record<string, unknown>
  if (!Array.isArray(body.results)) {
    throw new PlaneError('unsupported_server', 'The server did not answer as Plane API v1.')
  }
  return (body.results as unknown[])
    .map((raw) => (raw ?? {}) as Record<string, unknown>)
    .map((project) => ({ id: str(project.id), identifier: str(project.identifier) }))
    .filter((project) => project.id && project.identifier)
}

/**
 * A v1 row in the shape `map.ts` reads: v1 sends `project` (a UUID unless expanded) and
 * `sequence_id`, where v2 sends `project_id` and the composed `identifier`.
 */
function fromV1(raw: unknown, projectIdentifier: string): Record<string, unknown> | null {
  const row = (raw ?? {}) as Record<string, unknown>
  const project = row.project && typeof row.project === 'object' ? (row.project as Record<string, unknown>) : null
  const prefix = project ? str(project.identifier) : projectIdentifier
  const sequence = Number(row.sequence_id)
  const identifier = prefix && Number.isFinite(sequence) ? `${prefix}-${sequence}` : ''
  if (!identifier) return null
  return { ...row, project_id: project ? str(project.id) : str(row.project), identifier }
}

function isMineAndOpen(row: Record<string, unknown>, userId: string): boolean {
  const state = row.state && typeof row.state === 'object' ? (row.state as Record<string, unknown>) : null
  if (!state || !OPEN_GROUPS.has(str(state.group))) return false
  const assignees = Array.isArray(row.assignees) ? (row.assignees as Record<string, unknown>[]) : []
  return assignees.some((assignee) => str(assignee?.id) === userId)
}

function byUpdatedDesc(a: unknown, b: unknown): number {
  const at = Date.parse(str((a as Record<string, unknown>).updated_at))
  const bt = Date.parse(str((b as Record<string, unknown>).updated_at))
  return (Number.isFinite(bt) ? bt : 0) - (Number.isFinite(at) ? at : 0)
}

/** A work item in its project, by its key or by its UUID (a pasted project-issue URL, design K2 of keyboard-commands). */
export async function getItem(
  conn: Conn,
  slug: string,
  projectId: string,
  key: string,
  signal?: AbortSignal
): Promise<unknown> {
  if (flavorOf(conn) === 'v1') {
    // The project-scoped v1 route takes a UUID; a key is answered by the workspace route.
    if (!UUID.test(key)) return getItemByKey(conn, slug, key, signal)
    const path = `/api/v1/workspaces/${enc(slug)}/projects/${enc(projectId)}/issues/${enc(key)}/`
    return fromV1(await planeGet(conn, path, { query: { expand: V1_DETAIL_EXPAND }, signal }), '')
  }
  const path =
    `/api/v2/workspaces/${enc(slug)}/projects/${enc(projectId)}` + `/work-items/${enc(key)}/`
  return planeGet(conn, path, { query: { expand: DETAIL_EXPAND }, signal })
}

/** A work item by its key alone (`KEY-N`), from any project. */
export async function getItemByKey(conn: Conn, slug: string, key: string, signal?: AbortSignal): Promise<unknown> {
  if (flavorOf(conn) === 'v1') {
    const path = `/api/v1/workspaces/${enc(slug)}/issues/${enc(key)}/`
    return fromV1(await planeGet(conn, path, { query: { expand: V1_DETAIL_EXPAND }, signal }), '')
  }
  const path = `/api/v2/workspaces/${enc(slug)}/work-items/${enc(key)}/`
  return planeGet(conn, path, { query: { expand: DETAIL_EXPAND }, signal })
}

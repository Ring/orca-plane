import { assert, test } from 'orca/testing'
import { getItem, getItemByKey, listMyOpenItems, me } from './api'
import { type FakeAnswer, fakeFetch } from './fake-fetch'
import { PlaneError } from './http'

const conn = { apiBase: 'https://api.plane.so', token: 'plane_api_test' }
const USER = 'd9371857-5d13-4306-abe9-f3aefb05f40e'
const rows = (page: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${page}-${i}` }))

/** Pages keyed by the cursor they answer (`''` is the first). */
function pager(pages: Record<string, FakeAnswer>) {
  return fakeFetch((url) => pages[url.searchParams.get('cursor') ?? ''] ?? { status: 500 })
}

test('me() reads id and display name; 404 on v2 falls back to v1, 404 on both is unsupported', async () => {
  fakeFetch(() => ({ json: { id: USER, display_name: 'Dima' } }))
  assert.deepEqual(await me(conn), { id: USER, displayName: 'Dima', flavor: 'v2' })

  const fallback = fakeFetch((url) =>
    url.pathname === '/api/v2/users/me/'
      ? { status: 404, json: { error: 'x' } }
      : { json: { id: USER, display_name: 'Dima' } }
  )
  assert.deepEqual(await me(conn), { id: USER, displayName: 'Dima', flavor: 'v1' })
  assert.deepEqual(
    fallback.calls.map((call) => new URL(call.url).pathname),
    ['/api/v2/users/me/', '/api/v1/users/me/']
  )

  fakeFetch(() => ({ status: 404, json: { error: 'x' } }))
  await assert.rejects(me(conn), (e: unknown) => e instanceof PlaneError && e.kind === 'unsupported_server')
})

test('every page repeats the filters, order and page size (design D1)', async () => {
  const fake = pager({
    '': { json: { data: rows(1, 200), has_more: true, next_cursor: 'c2' } },
    c2: { json: { data: rows(2, 3), has_more: false, next_cursor: null } }
  })
  const result = await listMyOpenItems(conn, 'truelogic', USER)
  assert.equal(result.completeness, 'complete')
  assert.equal(result.rows.length, 203)
  assert.equal(fake.calls.length, 2)
  for (const [i, call] of fake.calls.entries()) {
    const url = new URL(call.url)
    assert.equal(url.pathname, '/api/v2/workspaces/truelogic/work-items/')
    const query = Object.fromEntries(url.searchParams)
    assert.deepEqual(query, {
      assignee_id: USER,
      state_group__in: 'backlog,unstarted,started',
      expand: 'state,assignees,labels',
      order_by: '-updated_at',
      paginate: 'cursor',
      per_page: '200',
      ...(i === 1 ? { cursor: 'c2' } : {})
    })
  }
})

function fivePages(lastHasMore: boolean) {
  const pages: Record<string, FakeAnswer> = {}
  for (let p = 1; p <= 5; p++) {
    const has = p < 5 || lastHasMore
    pages[p === 1 ? '' : `c${p}`] = { json: { data: rows(p, 200), has_more: has, next_cursor: has ? `c${p + 1}` : null } }
  }
  return pages
}

test('exactly 1,000 items and no more is complete', async () => {
  pager(fivePages(false))
  const result = await listMyOpenItems(conn, 's', USER)
  assert.deepEqual([result.rows.length, result.completeness], [1000, 'complete'])
})

test('1,000 items with more on the server is partial', async () => {
  const fake = pager(fivePages(true))
  const result = await listMyOpenItems(conn, 's', USER)
  assert.deepEqual([result.rows.length, result.completeness], [1000, 'partial'])
  assert.equal(fake.calls.length, 5)
})

test('a repeated or malformed cursor is partial', async () => {
  for (const next of ['', null, 42]) {
    pager({ '': { json: { data: rows(1, 2), has_more: true, next_cursor: next } } })
    const result = await listMyOpenItems(conn, 's', USER)
    assert.deepEqual([result.rows.length, result.completeness], [2, 'partial'])
  }
  const fake = pager({
    '': { json: { data: rows(1, 2), has_more: true, next_cursor: 'a' } },
    a: { json: { data: rows(2, 2), has_more: true, next_cursor: 'a' } }
  })
  const result = await listMyOpenItems(conn, 's', USER)
  assert.deepEqual([result.rows.length, result.completeness], [4, 'partial'])
  assert.equal(fake.calls.length, 2)
})

test('a failing later page keeps the loaded items, partial with the error', async () => {
  pager({
    '': { json: { data: rows(1, 200), has_more: true, next_cursor: 'c2' } },
    c2: { status: 502, json: { detail: 'upstream down' } }
  })
  const result = await listMyOpenItems(conn, 's', USER)
  assert.equal(result.rows.length, 200)
  assert.equal(result.completeness, 'partial')
  assert.match(result.error ?? '', /upstream down/)
})

test('a failing first page throws', async () => {
  pager({ '': { status: 404, json: { error: 'The requested resource was not found.' } } })
  await assert.rejects(listMyOpenItems(conn, 's', USER), (e: unknown) => e instanceof PlaneError && e.kind === 'not_found')
})

test('getItem asks for one item by key in its project', async () => {
  const fake = fakeFetch(() => ({ json: { id: 'x' } }))
  await getItem(conn, 'truelogic', 'p-1', 'DIOGEN-449')
  const url = new URL(fake.calls[0].url)
  assert.equal(url.pathname, '/api/v2/workspaces/truelogic/projects/p-1/work-items/DIOGEN-449/')
  assert.equal(url.searchParams.get('expand'), 'state,assignees,labels,parent')
})

test('getItemByKey asks for one item by key alone; a 404 is not_found', async () => {
  const fake = fakeFetch(() => ({ json: { id: 'x' } }))
  await getItemByKey(conn, 'truelogic', 'DIOGEN-449')
  const url = new URL(fake.calls[0].url)
  assert.equal(url.pathname, '/api/v2/workspaces/truelogic/work-items/DIOGEN-449/')
  assert.equal(url.searchParams.get('expand'), 'state,assignees,labels,parent')
  fakeFetch(() => ({ status: 404, json: { error: 'The requested resource was not found.' } }))
  await assert.rejects(getItemByKey(conn, 'truelogic', 'DIOGEN-1'), (e: unknown) => e instanceof PlaneError && e.kind === 'not_found')
})

test('getItem by UUID asks the project-scoped route; a 404 is not_found', async () => {
  const project = '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b'
  const id = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
  const fake = fakeFetch(() => ({ json: { id } }))
  await getItem(conn, 'truelogic', project, id)
  const url = new URL(fake.calls[0].url)
  assert.equal(url.pathname, `/api/v2/workspaces/truelogic/projects/${project}/work-items/${id}/`)
  assert.equal(url.searchParams.get('expand'), 'state,assignees,labels,parent')
  fakeFetch(() => ({ status: 404, json: { error: 'The requested resource was not found.' } }))
  await assert.rejects(getItem(conn, 'truelogic', project, id), (e: unknown) => e instanceof PlaneError && e.kind === 'not_found')
})

/** A Community Edition server: only /api/v1, no workspace-wide work items, no server-side filters. */
const v1conn = { apiBase: 'https://plane.example.com', token: 'plane_api_test', flavor: 'v1' as const }

const v1Row = (over: Record<string, unknown> = {}) => ({
  id: 'i1',
  sequence_id: 68,
  name: 'An item',
  project: 'p1',
  priority: 'none',
  state: { id: 's1', name: 'Todo', group: 'unstarted' },
  labels: [],
  assignees: [{ id: USER, display_name: 'Dima' }],
  updated_at: '2026-12-06T15:00:00+03:00',
  ...over
})

test('v1 reads every project, filters on the client and composes the key', async () => {
  const fake = fakeFetch((url) => {
    if (url.pathname === '/api/v1/workspaces/s/projects/') {
      return { json: { results: [{ id: 'p1', identifier: 'WEB' }, { id: 'p2', identifier: 'OPS' }] } }
    }
    if (url.pathname === '/api/v1/workspaces/s/projects/p1/issues/') {
      return {
        json: {
          results: [
            v1Row(),
            v1Row({ id: 'done', state: { id: 's2', name: 'Done', group: 'completed' } }),
            v1Row({ id: 'other', assignees: [{ id: 'someone', display_name: 'X' }] })
          ],
          next_page_results: false
        }
      }
    }
    return { json: { results: [v1Row({ id: 'i4', project: 'p2', sequence_id: 7 })], next_page_results: false } }
  })
  const result = await listMyOpenItems(v1conn, 's', USER)
  assert.equal(result.completeness, 'complete')
  const keys = result.rows.map((row) => {
    const record = row as Record<string, unknown>
    return [record.identifier, record.project_id]
  })
  assert.deepEqual(keys, [
    ['WEB-68', 'p1'],
    ['OPS-7', 'p2']
  ])
  assert.equal(fake.calls.length, 3)
  const issues = new URL(fake.calls[1].url)
  assert.equal(issues.pathname, '/api/v1/workspaces/s/projects/p1/issues/')
  assert.equal(issues.searchParams.get('expand'), 'state,assignees,labels')
  assert.equal(issues.searchParams.get('paginate'), 'cursor')
  assert.equal(issues.searchParams.get('per_page'), '200')
})

test('v1 walks issue pages with the cursor and sorts newest first', async () => {
  fakeFetch((url) => {
    if (url.pathname === '/api/v1/workspaces/s/projects/') {
      return { json: { results: [{ id: 'p1', identifier: 'WEB' }] } }
    }
    if (!url.searchParams.get('cursor')) {
      return {
        json: {
          results: [v1Row({ updated_at: '2026-12-01T10:00:00+03:00' })],
          next_page_results: true,
          next_cursor: 'c2'
        }
      }
    }
    return { json: { results: [v1Row({ id: 'i2', updated_at: '2026-12-06T10:00:00+03:00' })], next_page_results: false } }
  })
  const result = await listMyOpenItems(v1conn, 's', USER)
  assert.deepEqual(
    result.rows.map((row) => (row as Record<string, unknown>).id),
    ['i2', 'i1']
  )
})

test('v1 detail by key asks the workspace route and expands the project', async () => {
  const fake = fakeFetch(() => ({ json: v1Row({ project: { id: 'p1', identifier: 'WEB' } }) }))
  const item = (await getItemByKey(v1conn, 's', 'WEB-68')) as Record<string, unknown>
  assert.equal(item.identifier, 'WEB-68')
  const url = new URL(fake.calls[0].url)
  assert.equal(url.pathname, '/api/v1/workspaces/s/issues/WEB-68/')
  assert.equal(url.searchParams.get('expand'), 'state,assignees,labels,project')
})

test('v1 detail by project takes a UUID and falls back to the key route otherwise', async () => {
  const project = '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b'
  const id = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
  const fake = fakeFetch(() => ({ json: v1Row({ project: { id: project, identifier: 'WEB' } }) }))
  await getItem(v1conn, 's', project, id)
  assert.equal(new URL(fake.calls[0].url).pathname, `/api/v1/workspaces/s/projects/${project}/issues/${id}/`)
  await getItem(v1conn, 's', project, 'WEB-68')
  assert.equal(new URL(fake.calls[1].url).pathname, '/api/v1/workspaces/s/issues/WEB-68/')
})

test('v1 with no readable page throws unsupported, a bad later page is partial', async () => {
  fakeFetch(() => ({ json: { error: 'no' } }))
  await assert.rejects(
    listMyOpenItems(v1conn, 's', USER),
    (e: unknown) => e instanceof PlaneError && e.kind === 'unsupported_server'
  )

  fakeFetch((url) => {
    if (url.pathname === '/api/v1/workspaces/s/projects/') {
      return { json: { results: [{ id: 'p1', identifier: 'WEB' }, { id: 'p2', identifier: 'OPS' }] } }
    }
    if (url.pathname.endsWith('/p1/issues/')) {
      return { json: { results: [v1Row()], next_page_results: false } }
    }
    return { status: 502, json: { error: 'upstream down' } }
  })
  const result = await listMyOpenItems(v1conn, 's', USER)
  assert.deepEqual([result.rows.length, result.completeness], [1, 'partial'])
  assert.match(result.error ?? '', /upstream down/)
})


import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAccessVerifier } from '../lib/access.js'
import { createIdentityStore, userKey } from '../lib/identity.js'
import { checkInvocation, indexCatalog, PolicyError } from '../lib/policy.js'
import { startTeam, DSH_AUD } from './support/edge.mjs'

let team
before(async () => {
  team = await startTeam()
})
after(() => team.close())

const cfg = () => ({ teamDomain: team.origin, audiences: [DSH_AUD], emails: ['alice@x.test'], allowInsecureTeam: true })

test('access: accepts a valid JWT and lowercases the email', async () => {
  const verify = createAccessVerifier()
  const r = await verify(team.sign({ email: 'Alice@X.test' }), cfg())
  assert.equal(r.ok, true)
  assert.equal(r.email, 'alice@x.test')
  assert.equal(typeof r.exp, 'number')
})

test('access: rejects forged, wrong aud, wrong iss, expired, no email, not allowed, garbage', async () => {
  const verify = createAccessVerifier()
  const cases = {
    'bad signature': team.sign({ email: 'alice@x.test', key: 'rogue' }),
    'wrong audience': team.sign({ email: 'alice@x.test', aud: 'cockpit-aud' }),
    'wrong issuer': team.sign({ email: 'alice@x.test', iss: 'https://evil.example' }),
    expired: team.sign({ email: 'alice@x.test', exp: 1000 }),
    'no email (service token)': team.sign({}),
    'identity not allowed': team.sign({ email: 'bob@x.test' }),
    'no assertion': 'x.y',
  }
  for (const [reason, jwt] of Object.entries(cases)) {
    const r = await verify(jwt, cfg())
    assert.equal(r.ok, false, reason)
    assert.equal(r.reason, reason)
  }
})

test('access: an http team origin needs the test switch', async () => {
  const verify = createAccessVerifier()
  const r = await verify(team.sign({ email: 'alice@x.test' }), { ...cfg(), allowInsecureTeam: false })
  assert.equal(r.ok, false)
})

test('identity: one live email resolves; a disallowed email is ignored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'etude-id-'))
  const store = createIdentityStore({ usersDir: dir, allowedEmails: ['alice@x.test'] })
  const exp = Math.floor(Date.now() / 1000) + 3600
  assert.equal(store.remember('mallory@x.test', 'jwt-m', exp), false)
  assert.throws(() => store.resolveOwner(), /No Cloudflare Access identity/)
  store.remember('alice@x.test', 'jwt-a', exp)
  const owner = store.resolveOwner()
  assert.equal(owner.email, 'alice@x.test')
  assert.equal(owner.jwt, 'jwt-a')
  assert.equal(owner.home, join(dir, userKey('alice@x.test')))
  assert.deepEqual(JSON.parse(readFileSync(join(owner.home, 'owner.json'), 'utf8')), { email: 'alice@x.test' })
  rmSync(dir, { recursive: true })
})

test('identity: two live emails refuse; an older JWT does not replace a newer one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'etude-id-'))
  const store = createIdentityStore({ usersDir: dir, allowedEmails: ['alice@x.test', 'bob@x.test'] })
  const t = Math.floor(Date.now() / 1000)
  store.remember('alice@x.test', 'new', t + 3600)
  assert.equal(store.remember('alice@x.test', 'old', t + 100), false)
  assert.equal(store.resolveOwner().jwt, 'new')
  store.remember('bob@x.test', 'jwt-b', t + 3600)
  assert.throws(() => store.resolveOwner(), /More than one person/)
  rmSync(dir, { recursive: true })
})

test('identity: without a live JWT the single linked collection is used, local only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'etude-id-'))
  const now = { t: Date.now() }
  const store = createIdentityStore({ usersDir: dir, allowedEmails: ['alice@x.test'], now: () => now.t })
  store.remember('alice@x.test', 'jwt-a', Math.floor(now.t / 1000) + 120)
  store.resolveOwner()
  now.t += 120_000 // expired (and inside the 60 s margin)
  const owner = store.resolveOwner()
  assert.equal(owner.email, 'alice@x.test')
  assert.equal(owner.jwt, null)
  rmSync(dir, { recursive: true })
})

const catalog = indexCatalog({
  version: 'test',
  groups: [
    { name: 'deck', defaultVerb: 'list' },
    { name: 'settings', defaultVerb: 'get' },
    { name: 'sync', defaultVerb: 'status' },
    { name: 'account', defaultVerb: 'status' },
    { name: 'share', defaultVerb: 'list' },
    { name: 'plugin', defaultVerb: 'list' },
    { name: 'agents', defaultVerb: 'list' },
    { name: 'folder', defaultVerb: 'list' },
    { name: 'agenda', defaultVerb: 'list' },
    { name: 'notify', defaultVerb: 'list' },
    { name: 'terminal', defaultVerb: 'list' },
  ],
  commands: [
    { name: 'deck list' },
    { name: 'deck delete', writes: true, confirm: true, dryRun: true },
    { name: 'item add', writes: true },
    { name: 'pack import', writes: true },
    { name: 'sync status' },
    { name: 'sync now', writes: true },
    { name: 'sync setup', writes: true },
    { name: 'sync verify', writes: true },
    { name: 'account status' },
    { name: 'account delete', writes: true, confirm: true },
    { name: 'serve' },
    { name: 'settings key set', writes: true },
    { name: 'type folder delete', writes: true, confirm: true },
    { name: 'item delete', writes: true, confirm: true },
    { name: 'item archive', writes: true, dryRun: true },
    { name: 'card reset', writes: true, dryRun: true },
    { name: 'settings set', writes: true },
    { name: 'settings unset', writes: true },
    { name: 'settings test-ai' },
    { name: 'share list' },
    { name: 'share who' },
    { name: 'share invite', writes: true },
    { name: 'share stop', writes: true },
    { name: 'share remove', writes: true },
    { name: 'plugin list' },
    { name: 'plugin install', writes: true },
    { name: 'plugin permissions', writes: true },
    { name: 'agents list' },
    { name: 'agents add', writes: true },
    { name: 'folder list' },
    { name: 'folder write', writes: true },
    { name: 'folder sync on', writes: true },
    { name: 'mcp' },
    { name: 'settings consent agree', writes: true },
    { name: 'note canvas delete', writes: true },
    { name: 'note kanban add', writes: true },
    { name: 'activity off', writes: true },
    { name: 'agenda list' },
    { name: 'agenda export', writes: true },
    { name: 'sync password', writes: true },
    { name: 'account credits', writes: true },
    { name: 'feedback send', writes: true },
    { name: 'calendar list' },
    { name: 'calendar add', writes: true },
    { name: 'calendar remove', writes: true, confirm: true },
    { name: 'calendar delete', writes: true, confirm: true },
    { name: 'calendar subscribe', writes: true },
    { name: 'calendar sync', writes: true },
    { name: 'calendar export', writes: true },
    { name: 'agent cwd', writes: true },
    { name: 'agent rename', writes: true },
    { name: 'plugin validate-ui' },
    { name: 'note canvas batch', writes: true },
    { name: 'view workspace', writes: true },
    { name: 'agent btw', writes: true },
    { name: 'agent edit', writes: true },
    { name: 'agent search' },
    { name: 'skill list' },
    { name: 'skill install', writes: true },
    { name: 'note db row-add', writes: true },
    { name: 'note db row-rm', writes: true, confirm: true },
    { name: 'note db create', writes: true },
    { name: 'note db edit', writes: true },
    { name: 'note db automation-add', writes: true },
    { name: 'note db automation-edit', writes: true },
    { name: 'note db automation-rm', writes: true, confirm: true },
    { name: 'note db button-run', writes: true },
    { name: 'note db import-json', writes: true },
    { name: 'note db import-csv', writes: true },
    { name: 'note db prop-restore', writes: true },
    { name: 'note db prop-purge', writes: true, confirm: true },
    { name: 'note db verify-row', writes: true },
    { name: 'note db subitems-enable', writes: true },
    { name: 'note db subitems-disable', writes: true },
    { name: 'note db dependencies-enable', writes: true },
    { name: 'note db dependencies-disable', writes: true },
    { name: 'home spread-backlog', writes: true },
    { name: 'speech models' },
    { name: 'speech speak' },
    { name: 'speech transcribe' },
    { name: 'telemetry status' },
    { name: 'telemetry reset-id', writes: true },
    { name: 'telemetry internal', writes: true },
    { name: 'note lecture' },
    { name: 'notify send', writes: true },
    { name: 'notify list' },
    { name: 'notify read', writes: true },
    { name: 'notify dismiss', writes: true },
    { name: 'notify clear', writes: true },
    { name: 'terminal list' },
    { name: 'terminal new', writes: true },
    { name: 'terminal close', writes: true, confirm: true },
  ],
})

test('policy: resolves commands, group defaults and three-word verbs', () => {
  const env = { cwd: tmpdir(), dataDir: '/data/.dsh/dsh-etude' }
  assert.equal(checkInvocation(catalog, ['deck'], env).cmd.name, 'deck list')
  assert.throws(() => checkInvocation(catalog, ['type', 'folder', 'delete', 'A'], env), /type folder delete/)
  assert.equal(checkInvocation(catalog, ['item', 'add', '--deck', 'X'], env).writes, true)
})

test('policy: denies --db, sign-in, sync setup, account changes, serve, provider keys', () => {
  const env = { cwd: tmpdir(), dataDir: '/data/.dsh/dsh-etude' }
  for (const argv of [
    ['deck', 'list', '--db', '/tmp/x.db'],
    ['deck', 'list', '--db=/tmp/x.db'],
    ['sync', 'setup', '--server', 'https://evil.example'],
    ['sync', 'verify', 'lnk_x'],
    ['account', 'delete', '--yes'],
    ['serve'],
    ['settings', 'key', 'set', 'openai', 'sk'],
    ['nonsense'],
    [],
    ['--help'],
  ]) {
    assert.throws(() => checkInvocation(catalog, argv, env), PolicyError, argv.join(' '))
  }
  assert.equal(checkInvocation(catalog, ['sync', 'now'], env).cmd.name, 'sync now')
  assert.equal(checkInvocation(catalog, ['sync'], env).cmd.name, 'sync status')
})

test('policy: irreversible commands are refused with the archive equivalent, also with --yes or --dry-run', () => {
  const env = { cwd: tmpdir(), dataDir: '/data/.dsh/dsh-etude' }
  assert.throws(() => checkInvocation(catalog, ['deck', 'delete', 'Old', '--yes'], env), /irreversible.*"deck","archive"/)
  assert.throws(() => checkInvocation(catalog, ['deck', 'delete', 'Old', '--dry-run'], env), /irreversible/)
  assert.throws(() => checkInvocation(catalog, ['item', 'delete', 'x'], env), /"item","archive"/)
  assert.throws(() => checkInvocation(catalog, ['card', 'reset', '1'], env), /card","suspend"/)
  assert.throws(() => checkInvocation(catalog, ['type', 'folder', 'delete', 'A'], env), /irreversible/)
  assert.deepEqual(checkInvocation(catalog, ['item', 'archive', 'x', '--yes'], env).argv, ['item', 'archive', 'x'])
})

test('policy (Etude 3.3): sharing, plugins, agents, folders, mcp and AI consent stay with the user', () => {
  const env = { cwd: tmpdir(), dataDir: '/data/.dsh/dsh-etude' }
  for (const argv of [
    ['share', 'invite', 'Space', 'bob@x.test'],
    ['share', 'stop', 'Space'],
    ['share', 'remove', 'Space', 'bob@x.test'],
    ['plugin', 'install', 'some-plugin'],
    ['plugin', 'permissions', 'p', '--grant', 'net'],
    ['agents', 'add', 'Bot'],
    ['folder'],
    ['folder', 'write', '/home/u/x.md'],
    ['folder', 'sync', 'on', '/home/u'],
    ['mcp'],
    ['settings', 'consent', 'agree', 'openai'],
  ]) {
    assert.throws(() => checkInvocation(catalog, argv, env), PolicyError, argv.join(' '))
  }
  assert.throws(() => checkInvocation(catalog, ['share', 'stop', 'S'], env), /reaches other people.*Allowed: share list/)
  assert.throws(() => checkInvocation(catalog, ['note', 'canvas', 'delete', 'C', 'e1'], env), /irreversible/)
  assert.throws(() => checkInvocation(catalog, ['activity', 'off', '--delete'], env), /without --delete/)
  assert.equal(checkInvocation(catalog, ['activity', 'off'], env).cmd.name, 'activity off')
  assert.equal(checkInvocation(catalog, ['share'], env).cmd.name, 'share list')
  assert.equal(checkInvocation(catalog, ['share', 'who'], env).cmd.name, 'share who')
  assert.equal(checkInvocation(catalog, ['plugin', 'list'], env).cmd.name, 'plugin list')
  assert.equal(checkInvocation(catalog, ['agents'], env).cmd.name, 'agents list')
  assert.equal(checkInvocation(catalog, ['note', 'kanban', 'add', 'Board', 'Card'], env).writes, true)
})

test('policy (Etude 3.6): the agenda runs; the Sync password and AI credits stay with the user', () => {
  const env = { cwd: tmpdir(), dataDir: '/data/.dsh/dsh-etude' }
  assert.equal(checkInvocation(catalog, ['agenda'], env).cmd.name, 'agenda list')
  assert.equal(checkInvocation(catalog, ['agenda', 'export', '-o', 'agenda.ics'], env).writes, true)
  assert.throws(() => checkInvocation(catalog, ['agenda', 'export', '-o', '/data/.dsh/dsh-etude/users/x.ics'], env), /data directory/)
  assert.throws(() => checkInvocation(catalog, ['sync', 'password'], env), /Allowed: sync status, sync now/)
  assert.throws(() => checkInvocation(catalog, ['account', 'credits'], env), /payments are the user's/)
  assert.throws(() => checkInvocation(catalog, ['account', 'credits', '--buy', '10k'], env), PolicyError)
})

test('policy (Etude 3.8): the calendar runs; feeds, feedback and agent folders stay with the user', () => {
  const env = { cwd: tmpdir(), dataDir: '/data/.dsh/dsh-etude' }
  assert.equal(checkInvocation(catalog, ['calendar', 'list'], env).cmd.name, 'calendar list')
  assert.equal(checkInvocation(catalog, ['calendar', 'add', 'Exam', '--start', '2027-01-10'], env).writes, true)
  assert.throws(() => checkInvocation(catalog, ['calendar', 'remove', 'ev1', '--yes'], env), /irreversible/)
  assert.throws(() => checkInvocation(catalog, ['calendar', 'delete', 'Personal'], env), /irreversible/)
  assert.throws(() => checkInvocation(catalog, ['calendar', 'subscribe', 'https://evil.example/x.ics'], env), /outside URL/)
  assert.throws(() => checkInvocation(catalog, ['calendar', 'sync', '--all'], env), /outside URL/)
  assert.throws(() => checkInvocation(catalog, ['calendar', 'export', '--output', '/data/.dsh/dsh-etude/users/x.ics'], env), /data directory/)
  assert.throws(() => checkInvocation(catalog, ['feedback', 'send', 'hello there', '--dry-run'], env), /Etude team/)
  assert.throws(() => checkInvocation(catalog, ['agent', 'cwd', 'c1', '/home/u'], env), /folder on this computer/)
  assert.equal(checkInvocation(catalog, ['agent', 'rename', 'c1', 'Exam prep'], env).cmd.name, 'agent rename')
  assert.equal(checkInvocation(catalog, ['plugin', 'validate-ui', '--css', 'a{}'], env).cmd.name, 'plugin validate-ui')
  assert.equal(checkInvocation(catalog, ['view', 'workspace', 'study'], env).cmd.name, 'view workspace')
})

test('policy (Etude 3.8.24): databases and the backlog spread run; the side chat, message edits and skill installs stay with the user', () => {
  const env = { cwd: tmpdir(), dataDir: '/data/.dsh/dsh-etude' }
  assert.equal(checkInvocation(catalog, ['note', 'db', 'row-add', 'Reading', '--data', '{}'], env).writes, true)
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'row-rm', 'Reading', 'r1', '--yes'], env), /irreversible/)
  assert.equal(checkInvocation(catalog, ['home', 'spread-backlog', '--days', '5'], env).writes, true)
  assert.equal(checkInvocation(catalog, ['agent', 'search', 'exam'], env).cmd.name, 'agent search')
  assert.throws(() => checkInvocation(catalog, ['agent', 'btw', 'c1', 'what', 'is', 'this'], env), /assistant/)
  assert.throws(() => checkInvocation(catalog, ['agent', 'edit', 'c1', 'm1', 'new words'], env), /assistant/)
  assert.equal(checkInvocation(catalog, ['skill', 'list'], env).cmd.name, 'skill list')
  assert.throws(() => checkInvocation(catalog, ['skill', 'install', 'etude', '--target', 'claude'], env), /folder on this computer/)
})

test('policy (Etude 3.9): telemetry status reads; speech, install-id resets and the traffic mode stay with the user', () => {
  const env = { cwd: tmpdir(), dataDir: '/data/.dsh/dsh-etude' }
  assert.equal(checkInvocation(catalog, ['telemetry', 'status'], env).writes, false)
  assert.throws(() => checkInvocation(catalog, ['telemetry', 'reset-id'], env), /install ID/)
  assert.throws(() => checkInvocation(catalog, ['telemetry', 'reset-id', '--dry-run'], env), /install ID/)
  assert.throws(() => checkInvocation(catalog, ['telemetry', 'internal', 'on'], env), /classified/)
  assert.throws(() => checkInvocation(catalog, ['speech', 'models'], env), /outside AI provider/)
  assert.throws(() => checkInvocation(catalog, ['speech', 'speak', 'hello'], env), /outside AI provider/)
  assert.throws(() => checkInvocation(catalog, ['speech', 'transcribe', '-'], env), /outside AI provider/)
})

test('policy (Etude 3.9.3): the inbox can be read, not sent to or cleared; lectures and terminals stay with the user', () => {
  const env = { cwd: tmpdir(), dataDir: '/data/.dsh/dsh-etude' }
  assert.equal(checkInvocation(catalog, ['notify', 'list', '--unread'], env).writes, false)
  assert.equal(checkInvocation(catalog, ['notify'], env).cmd.name, 'notify list')
  assert.equal(checkInvocation(catalog, ['notify', 'read', '--all'], env).writes, true)
  assert.throws(() => checkInvocation(catalog, ['notify', 'send', '--title', 'Hi'], env), /oldest inbox items/)
  assert.throws(() => checkInvocation(catalog, ['notify', 'send', '--title', 'Hi', '--dry-run'], env), /oldest inbox items/)
  assert.throws(() => checkInvocation(catalog, ['notify', 'dismiss', 'abc'], env), /cannot be brought back/)
  assert.throws(() => checkInvocation(catalog, ['notify', 'clear'], env), /Allowed: notify list, notify read/)
  assert.throws(() => checkInvocation(catalog, ['note', 'lecture', '--visuals'], env), /AI key/)
  assert.throws(() => checkInvocation(catalog, ['terminal'], env), /shells on this computer/)
  assert.throws(() => checkInvocation(catalog, ['terminal', 'list'], env), /shells on this computer/)
  assert.throws(() => checkInvocation(catalog, ['terminal', 'new', '--cwd', '/'], env), /shells on this computer/)
  assert.throws(() => checkInvocation(catalog, ['terminal', 'close', '00000000-0000-0000-0000-000000000000'], env), /shells on this computer/)
})

test('policy (Etude 3.9.7): database structure runs; buttons, automations and JSON imports stay with the user', () => {
  const env = { cwd: tmpdir(), dataDir: '/data/.dsh/dsh-etude' }
  // Reversible: a soft-deleted property comes back, a verification is undone with --state unverified,
  // sub-items and dependencies switch off again and keep their links.
  assert.equal(checkInvocation(catalog, ['note', 'db', 'prop-restore', 'Projects', 'estimate'], env).writes, true)
  assert.equal(checkInvocation(catalog, ['note', 'db', 'verify-row', 'Projects', 'r1', '--prop', 'verified', '--state', 'verified', '--days', '90'], env).writes, true)
  assert.equal(checkInvocation(catalog, ['note', 'db', 'verify-row', 'Projects', 'r1', '--state', 'unverified'], env).writes, true)
  assert.equal(checkInvocation(catalog, ['note', 'db', 'subitems-enable', 'Projects'], env).writes, true)
  assert.equal(checkInvocation(catalog, ['note', 'db', 'subitems-disable', 'Projects'], env).writes, true)
  assert.equal(checkInvocation(catalog, ['note', 'db', 'dependencies-enable', 'Projects', '--shift-mode', 'shift_overlapping'], env).writes, true)
  assert.equal(checkInvocation(catalog, ['note', 'db', 'dependencies-disable', 'Projects'], env).writes, true)
  assert.equal(checkInvocation(catalog, ['note', 'db', 'subitems-enable', 'Projects', '--dry-run'], env).writes, false)
  assert.equal(checkInvocation(catalog, ['note', 'db', 'import-csv', 'Projects', '--csv', 'Name\nA'], env).writes, true)

  // Irreversible or acting beyond the change asked for: refused, also as a dry run.
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'button-run', 'Projects', 'r1', '--prop', 'action'], env), /confirmation step/)
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'button-run', 'Projects', 'r1', '--prop', 'action', '--confirm'], env), /confirmation step/)
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'button-run', 'Projects', '--prop', 'action', '--dry-run'], env), /confirmation step/)
  const rule = JSON.stringify({ triggers: [{ type: 'page_added' }], actions: [{ type: 'archive_row' }] })
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'automation-add', 'Projects', '--name', 'Auto', '--data', rule], env), /automation-rm is irreversible/)
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'automation-add', 'Projects', '--data', rule, '--dry-run'], env), /automation-rm is irreversible/)
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'automation-edit', 'Projects', 'a1', '--data', '{"enabled":false}'], env), /user's automations/)
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'automation-rm', 'Projects', 'a1', '--yes'], env), /irreversible/)
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'prop-purge', 'Projects', 'estimate', '--yes'], env), /irreversible/)
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'import-json', 'Projects', '--json', '-'], { ...env, stdin: '{}' }), /replaces the whole database/)
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'import-json', 'Projects', '--json', '{}', '--mode', 'merge'], env), /replaces the whole database/)
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'import-json', 'Projects', '--json-file', 'db.json'], env), /replaces the whole database/)
})

test('policy (Etude 3.9.7): note db edit and create cannot set automations through --data', () => {
  const env = { cwd: tmpdir(), dataDir: '/data/.dsh/dsh-etude' }
  const rules = { automations: [{ id: 'a1', enabled: true, triggers: [{ type: 'page_added' }], actions: [{ type: 'archive_row' }] }] }
  // The settings the agent may change still run.
  assert.equal(checkInvocation(catalog, ['note', 'db', 'edit', 'Projects', '--data', '{"description":"This quarter"}'], env).writes, true)
  assert.equal(checkInvocation(catalog, ['note', 'db', 'edit', 'Projects', '--data={"locked":false}'], env).writes, true)
  assert.equal(checkInvocation(catalog, ['note', 'db', 'edit', 'Projects', '--data', '-'], { ...env, stdin: '{"description":"x"}' }).writes, true)
  assert.equal(checkInvocation(catalog, ['note', 'db', 'create', 'Projects', '--template', 'tasks'], env).writes, true)
  assert.equal(checkInvocation(catalog, ['note', 'db', 'create', 'Library', '--data', '{"version":1,"automations":[]}'], env).writes, true)
  // Adding, replacing or clearing the rules is refused in every form of --data.
  for (const value of [rules, { automations: [] }, { automations: null }, { description: 'x', automations: [] }]) {
    const json = JSON.stringify(value)
    assert.throws(() => checkInvocation(catalog, ['note', 'db', 'edit', 'Projects', '--data', json], env), /with automations/, json)
    assert.throws(() => checkInvocation(catalog, ['note', 'db', 'edit', 'Projects', `--data=${json}`], env), /with automations/, json)
    assert.throws(() => checkInvocation(catalog, ['note', 'db', 'edit', 'Projects', '--data', '-'], { ...env, stdin: json }), /with automations/, json)
  }
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'create', 'Library', '--data', JSON.stringify({ version: 1, ...rules })], env), /with automations/)
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'create', 'Library', '--data', '-'], { ...env, stdin: JSON.stringify(rules) }), /with automations/)
  // --data that is not a JSON object fails closed instead of reaching Etude unchecked.
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'edit', 'Projects', '--data', 'not json'], env), /JSON object/)
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'edit', 'Projects', '--data', '[]'], env), /JSON object/)
  assert.throws(() => checkInvocation(catalog, ['note', 'db', 'edit', 'Projects', '--data'], env), /JSON object/)
})

test('policy (Etude 3.8): note canvas batch runs adds and edits, never a delete', () => {
  const env = { cwd: tmpdir(), dataDir: '/data/.dsh/dsh-etude' }
  const add = JSON.stringify([{ action: 'add', type: 'rectangle', text: 'A' }, { action: 'edit', element: 'e1', text: 'B' }])
  const del = JSON.stringify([{ action: 'add', type: 'text', text: 'A' }, { action: 'delete', element: 'e1' }])
  assert.equal(checkInvocation(catalog, ['note', 'canvas', 'batch', 'C', '--ops', add], env).writes, true)
  assert.equal(checkInvocation(catalog, ['note', 'canvas', 'batch', 'C', `--ops=${add}`], env).writes, true)
  assert.equal(checkInvocation(catalog, ['note', 'canvas', 'batch', 'C', '--ops', '-'], { ...env, stdin: add }).writes, true)
  assert.throws(() => checkInvocation(catalog, ['note', 'canvas', 'batch', 'C', '--ops', del], env), /delete operation/)
  assert.throws(() => checkInvocation(catalog, ['note', 'canvas', 'batch', 'C', `--ops=${del}`], env), /delete operation/)
  assert.throws(() => checkInvocation(catalog, ['note', 'canvas', 'batch', 'C', '--ops', '-'], { ...env, stdin: del }), /delete operation/)
  assert.throws(() => checkInvocation(catalog, ['note', 'canvas', 'batch', 'C', '--ops', '-'], env), /JSON array/)
  assert.throws(() => checkInvocation(catalog, ['note', 'canvas', 'batch', 'C'], env), /JSON array/)
  // An op without `action` is a delete when it has `elements` (the CLI's own rule); unknown actions and non-objects are refused too.
  for (const bad of [[{ elements: ['e1'] }], [{ action: 'add', type: 'text' }, { elements: ['e1'] }], [{ action: 'remove', element: 'e1' }], [{ action: 'Delete', element: 'e1' }], ['e1'], [null]]) {
    assert.throws(() => checkInvocation(catalog, ['note', 'canvas', 'batch', 'C', '--ops', JSON.stringify(bad)], env), /not available here/, JSON.stringify(bad))
  }
  assert.equal(checkInvocation(catalog, ['note', 'canvas', 'batch', 'C', '--ops', JSON.stringify([{ type: 'text', text: 'A' }, { element: 'e1', text: 'B' }])], env).writes, true)
  const pic = JSON.stringify([{ action: 'add', type: 'image', file: '/data/.dsh/dsh-etude/users/bob/etude.db' }])
  assert.throws(() => checkInvocation(catalog, ['note', 'canvas', 'batch', 'C', '--ops', pic], env), /data directory/)
})

test('policy: AI grading settings are refused, other settings are not', () => {
  const env = { cwd: tmpdir(), dataDir: '/data/.dsh/dsh-etude' }
  for (const argv of [
    ['settings', 'set', 'ai.feedback.url=https://x'],
    ['settings', 'set', 'dayStartHour=4', 'ai.decision=null'],
    ['settings', 'set', 'ai={"feedback":null}'],
    ['settings', 'unset', 'ai.feedback'],
    ['settings', 'test-ai'],
  ]) {
    assert.throws(() => checkInvocation(catalog, argv, env), PolicyError, argv.join(' '))
  }
  assert.equal(checkInvocation(catalog, ['settings', 'set', 'dayStartHour=4'], env).cmd.name, 'settings set')
  assert.equal(checkInvocation(catalog, ['settings', 'set', 'accent=teal'], env).cmd.name, 'settings set')
})

test('policy: with aiGrading on, test-ai runs but ai.* settings and keys stay plugin-owned', () => {
  const env = { cwd: tmpdir(), dataDir: '/data/.dsh/dsh-etude', aiGrading: true }
  assert.equal(checkInvocation(catalog, ['settings', 'test-ai'], env).cmd.name, 'settings test-ai')
  for (const argv of [
    ['settings', 'set', 'ai.feedback.url=https://x'],
    ['settings', 'unset', 'ai.feedback'],
    ['settings', 'key', 'set', 'OPENROUTER_API_KEY'],
    ['settings', 'chatgpt', 'login'],
  ]) {
    assert.throws(() => checkInvocation(catalog, argv, env), PolicyError, argv.join(' '))
  }
})

test('policy: no path argument may reach into the data directory, also through a symlink', () => {
  const root = mkdtempSync(join(tmpdir(), 'etude-pol-'))
  const dataDir = join(root, 'data')
  const ws = join(root, 'ws')
  mkdirSync(join(dataDir, 'users', 'bob'), { recursive: true })
  mkdirSync(ws)
  symlinkSync(join(dataDir, 'users', 'bob'), join(ws, 'link'))
  const env = { cwd: ws, dataDir }
  for (const argv of [
    ['pack', 'import', join(dataDir, 'users', 'bob', 'etude.db')],
    ['pack', 'import', '../data/users/bob/x.md'],
    ['pack', 'import', 'link/etude.db'],
    ['item', 'add', '--fields-file=../data/users/bob/f.json'],
    ['item', 'add', '--set-file', 'back=../data/users/bob/sync/dev.json'],
    ['pack', 'import', `file://${dataDir}/users/bob/x.md`],
  ]) {
    assert.throws(() => checkInvocation(catalog, argv, env), /data directory/, argv.join(' '))
  }
  assert.throws(() => checkInvocation(catalog, ['deck', 'list'], { cwd: join(dataDir, 'users'), dataDir }), /working directory/)
  assert.equal(checkInvocation(catalog, ['pack', 'import', 'deck.md'], env).cmd.name, 'pack import')
  rmSync(root, { recursive: true })
})

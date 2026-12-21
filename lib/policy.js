// Which `etude` invocations the agent may run.
//
// The catalog is Etude's own (`etude commands`, cached at install). The runner checks the
// resolved command again with Etude's parser, so a mismatch fails closed.
//
// Nothing irreversible runs (owner's decision, 2026-11-11): every command Etude marks `confirm`
// (it needs --yes), plus the few irreversible ones it does not mark, is refused outright, with
// no approval path. The refusal names the archive equivalent where one exists.

import { realpathSync } from 'node:fs'
import { dirname, isAbsolute, resolve, sep } from 'node:path'

/** Commands the plugin owns or that reach outside the collection. Prefix match on whole words. */
const DENIED = [
  { prefix: 'serve', why: 'the plugin runs Etude as a CLI; the browser app is at the Etude URL' },
  { prefix: 'update', why: 'the Etude version is pinned by dsh-etude' },
  { prefix: 'settings key', why: 'AI provider keys are not managed through the agent' },
  { prefix: 'settings chatgpt', why: 'AI provider sign-in is not managed through the agent' },
  { prefix: 'market publish', why: 'publishing to the public market is done by the user' },
  { prefix: 'market index', why: 'market maintenance is not part of this tool' },
  { prefix: 'agent ask', why: "Etude's own assistant needs an AI key; you are the assistant here" },
  { prefix: 'settings consent', why: 'consent to AI providers is given by the user in the app' },
  { prefix: 'mcp', why: 'the plugin is the agent connection; it does not start a second server' },
  { prefix: 'folder', why: 'folders are files on this computer outside the collection; the user opens them in the app' },
  // 3.8: a report goes to the Etude team, outside the user's account.
  { prefix: 'feedback', why: 'a report goes to the Etude team; the user sends feedback from the app' },
  // 3.8: a feed subscription makes this host fetch any URL, again on every refresh.
  { prefix: 'calendar subscribe', why: 'subscribing to a feed fetches an outside URL; the user subscribes in the app' },
  { prefix: 'calendar sync', why: 'refreshing a subscription fetches an outside URL; the app refreshes it' },
  // 3.8: points an external agent of the user's at a folder on this computer.
  { prefix: 'agent cwd', why: "an external agent's working folder is a folder on this computer; the user sets it in the app" },
  // 3.8.24: like `agent ask`, a side chat and an edited message make Etude's own assistant answer.
  { prefix: 'agent btw', why: "Etude's own assistant needs an AI key; you are the assistant here" },
  { prefix: 'agent edit', why: "Etude's own assistant needs an AI key; you are the assistant here" },
  // 3.8.24: copies a bundled skill into an agent's skills folder on this computer.
  { prefix: 'skill install', why: "installing a skill writes to an agent's folder on this computer; the user installs skills" },
  // 3.9: speech sends audio or text to an outside AI provider with the user's keys (and `speech models` reports those keys).
  { prefix: 'speech', why: 'speech goes to an outside AI provider with the user\'s keys; the plugin owns AI, and the user dictates or listens in the app' },
  // 3.9: telemetry changes who this install is to the Etude team and how its traffic is counted.
  { prefix: 'telemetry reset-id', why: 'it rotates the install ID and drops queued usage events; that is the user\'s privacy choice, made in the app' },
  { prefix: 'telemetry internal', why: 'it changes how this device\'s traffic is classified for the Etude team; the user decides that' },
  // 3.9.3: like `agent ask`, a lecture sends the transcript to Etude's own assistant with the user's AI keys.
  { prefix: 'note lecture', why: "it sends the transcript to Etude's own assistant, which needs an AI key; you are the assistant here, write the lecture notes yourself" },
  // 3.9.3: terminals are shells on this computer, outside the collection; Etude itself refuses them to agents.
  { prefix: 'terminal', why: 'terminals are shells on this computer, outside the collection; only the user opens them in the app' },
  // 3.9.7: a button runs the steps its owner set up, also past a confirmation step meant for the user (--confirm),
  // writes rows into other databases and fires the database's automations.
  { prefix: 'note db button-run', why: 'a button runs the steps the user set up, past its confirmation step, and can write into other databases; make the change itself with note db row-edit or row-add, or ask the user to press the button in the app' },
  // 3.9.7: an automation keeps acting on the user's rows at every later edit, and only `note db automation-rm`
  // (needs --yes, so refused) takes one away; an edit can rewrite or switch off one of the user's own rules.
  { prefix: 'note db automation-add', why: "an automation keeps changing the user's rows on every later edit, and the agent cannot remove one again (automation-rm is irreversible); the user sets up automations in the app" },
  { prefix: 'note db automation-edit', why: "it rewrites or switches off one of the user's automations; the user changes automations in the app" },
  // 3.9.7: replace (the default) swaps the whole database for the JSON, so rows not in it are gone, and the JSON
  // can carry automations and row pages.
  { prefix: 'note db import-json', why: 'by default it replaces the whole database, so rows missing from the JSON are gone, and the JSON can bring automations; add rows with note db row-add or note db import-csv (appends)' },
]
/** In these groups only the listed verbs run; the plugin owns sign-in and the Sync connection. */
const GROUP_ALLOW = {
  // `sync password` (3.6) changes the vault password: a setting the user changes in the app.
  sync: ['sync status', 'sync now'],
  // `account credits` (3.6) reads an AI credit balance but with --buy makes a checkout link; the
  // plugin's AI goes through the Etude server, and paying is the user's.
  account: ['account status', 'account devices'],
  // Sharing invites people by email and `share stop`/`share remove` act on the server for everyone.
  share: ['share list', 'share members', 'share who', 'share activity'],
  // Installing or granting a plugin runs code in the user's app; the user does that.
  plugin: ['plugin list', 'plugin show', 'plugin check', 'plugin validate-ui'],
  // Agent profiles carry an AI "brain"; the plugin owns AI.
  agents: ['agents list', 'agents show'],
  // 3.9.3: the local inbox. `notify send` deletes the oldest items past 200, and nothing in Etude brings a
  // dismissed notification back (`notify dismiss`, `notify clear`). The plugin talks to the user in the chat.
  notify: ['notify list', 'notify read'],
}
const GROUP_WHY = {
  sync: "dsh-etude connects this collection to the user's Etude account itself.",
  account: "dsh-etude connects this collection to the user's Etude account itself, and payments are the user's.",
  share: 'sharing reaches other people; the user shares from the app.',
  plugin: 'plugins run code in the app; the user installs and grants them.',
  agents: 'agent profiles choose an AI provider; the plugin owns AI.',
  notify: 'sending deletes the oldest inbox items past 200 and a dismissed notification cannot be brought back; tell the user in the chat instead.',
}
/** Irreversible commands Etude does not mark `confirm`. */
const IRREVERSIBLE = ['card reset', 'market comment-delete', 'note canvas delete']
/** Where to point the agent instead. */
const INSTEAD = {
  'deck delete': 'Archive the deck instead: ["deck","archive",<deck>] (undo with "deck unarchive").',
  'item delete': 'Archive the items instead: ["item","archive",<ids or --query>] (undo with "item unarchive").',
  'note delete': 'Archive the page instead: ["note","archive",<page>] (undo with "note unarchive").',
  'card prune': 'Suspend the leftover cards instead: ["card","suspend","--query","is:leftover"] (undo with "card unsuspend").',
  'card reset': 'To take cards out of study, suspend them: ["card","suspend",...]; to move them, use ["card","due",...,"--in","1d"].',
  'media prune': 'Unused media files can stay; they take no study time.',
  'activity off': 'Stop recording without --delete; what was recorded stays.',
}
/** Settings keys the agent may not change: the plugin owns AI grading (off, or through the Etude server). */
const AI_KEY = /^(fields\.)?ai(\.|=|$)/

export class PolicyError extends Error {
  constructor(message) {
    super(message)
    this.code = 'denied'
  }
}

/** name -> command spec, plus group defaults, from the `etude commands` JSON. */
export function indexCatalog(catalog) {
  const commands = new Map()
  for (const c of catalog.commands || []) commands.set(c.name, c)
  const groups = new Map()
  for (const g of catalog.groups || []) groups.set(g.name, g)
  return { commands, groups, version: catalog.version }
}

/**
 * The command an argv names: the longest run of leading words that is a command, or a bare
 * group (its default verb). Mirrors Etude's own `locate`; the runner re-checks with Etude.
 */
export function resolveCommand(index, argv) {
  const words = []
  for (const token of argv) {
    if (token.startsWith('-')) break
    words.push(token)
    if (words.length === 3) break
  }
  for (let n = words.length; n >= 1; n--) {
    const name = words.slice(0, n).join(' ')
    if (index.commands.has(name)) return index.commands.get(name)
  }
  if (words.length >= 1 && index.groups.has(words[0])) {
    const g = index.groups.get(words[0])
    if (g.defaultVerb) return index.commands.get(`${g.name} ${g.defaultVerb}`) || null
  }
  return null
}

function within(path, root) {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)
}

/** The real path, following symlinks of the longest existing ancestor. */
function realish(path) {
  let current = path
  const tail = []
  for (;;) {
    try {
      return resolve(realpathSync(current), ...tail.reverse())
    } catch {
      const parent = dirname(current)
      if (parent === current) return path
      tail.push(current.slice(parent.length + 1))
      current = parent
    }
  }
}

/** Candidate path strings in one token: the token, `--flag=value`, `field=path`, `file://...`. */
function pathCandidates(token) {
  const out = [token]
  const eq = token.indexOf('=')
  if (eq > 0) out.push(token.slice(eq + 1))
  for (const value of [...out]) if (value.startsWith('file://')) {
    try {
      out.push(new URL(value).pathname)
    } catch {
      // not a URL
    }
  }
  return out.filter((v) => v && v !== '-')
}

/** The operations of `note canvas batch`, from `--ops JSON`, `--ops=JSON` or `--ops -` (stdin). */
function canvasOps(argv, stdin) {
  let raw = null
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--') break
    if (argv[i] === '--ops') raw = argv[i + 1] ?? null
    else if (argv[i].startsWith('--ops=')) raw = argv[i].slice('--ops='.length)
  }
  if (raw === '-') raw = stdin
  let ops
  try {
    ops = JSON.parse(raw)
  } catch {
    ops = null
  }
  if (!Array.isArray(ops)) throw new PolicyError('`etude note canvas batch` needs --ops with a JSON array of operations (inline, or "-" with the text in stdin).')
  return ops
}

/** The `--data` JSON object of a command, from `--data JSON`, `--data=JSON` or `--data -` (stdin); null when absent. */
function dataObject(name, argv, stdin) {
  let raw = null
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--') break
    if (argv[i] === '--data') raw = argv[i + 1] ?? ''
    else if (argv[i].startsWith('--data=')) raw = argv[i].slice('--data='.length)
  }
  if (raw === null) return null
  if (raw === '-') raw = stdin
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    data = null
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new PolicyError(`\`etude ${name}\` needs --data with a JSON object (inline, or "-" with the text in stdin).`)
  return data
}

/** Every string inside a JSON value. */
function strings(value) {
  if (typeof value === 'string') return [value]
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings)
  return []
}

/**
 * Check one invocation.
 * @returns {{ cmd: object, argv: string[], writes: boolean }}
 * @throws {PolicyError}
 */
export function checkInvocation(index, argv, { cwd, dataDir, aiGrading = false, stdin = '' }) {
  if (!Array.isArray(argv) || argv.length === 0) throw new PolicyError('Give the etude command as args, e.g. ["deck","list"].')
  if (argv.some((a) => typeof a !== 'string')) throw new PolicyError('Every argument must be a string.')
  if (argv[0].startsWith('-')) throw new PolicyError('Put the command first, flags after it, e.g. ["item","list","--format","table"].')
  for (const a of argv) {
    if (a === '--db' || a.startsWith('--db=')) throw new PolicyError('--db is not available: the tool always uses your own collection.')
    if (a === '--') break
  }
  const cmd = resolveCommand(index, argv)
  if (!cmd) throw new PolicyError(`Unknown etude command "${argv.slice(0, 2).join(' ')}". Run ["commands"] or ["<group>","--help"].`)
  for (const d of DENIED) {
    if (cmd.name === d.prefix || cmd.name.startsWith(d.prefix + ' ')) throw new PolicyError(`\`etude ${cmd.name}\` is not available here: ${d.why}.`)
  }
  const group = cmd.name.split(' ')[0]
  if (GROUP_ALLOW[group] && !GROUP_ALLOW[group].includes(cmd.name)) {
    throw new PolicyError(
      `\`etude ${cmd.name}\` is not available here: ${GROUP_WHY[group]} Allowed: ${GROUP_ALLOW[group].join(', ')}.`,
    )
  }

  // 3.8: `note canvas batch` carries add, edit and delete operations in one JSON list; a delete
  // in it is as irreversible as `note canvas delete`, and an add may name a picture file.
  const ops = cmd.name === 'note canvas batch' ? canvasOps(argv, stdin) : []
  // The CLI resolves an op without `action` as add (has `type`), delete (has `elements`) or edit,
  // so only an explicit add or edit passes; anything that resolves to delete or is unknown is refused.
  const actionOf = (op) => (op && typeof op === 'object' ? (op.action ?? ('type' in op ? 'add' : 'elements' in op ? 'delete' : 'edit')) : null)
  if (ops.some((op) => actionOf(op) !== 'add' && actionOf(op) !== 'edit')) {
    throw new PolicyError('`etude note canvas batch` with a delete operation is not available here: the agent never runs irreversible commands. Leave the delete out; the user removes elements in the app.')
  }

  // 3.9.7: `note db edit` takes the whole automations list in --data (null or [] removes every rule), and
  // `note db create --data` a full database with its automations; both bypass the automation-* refusals.
  if (cmd.name === 'note db edit' || cmd.name === 'note db create') {
    const data = dataObject(cmd.name, argv, stdin)
    const automations = data && Object.hasOwn(data, 'automations') ? data.automations : undefined
    if (cmd.name === 'note db edit' ? automations !== undefined : Array.isArray(automations) && automations.length > 0) {
      throw new PolicyError(`\`etude ${cmd.name}\` with automations is not available here: automations keep changing the user's rows on every later edit; the user sets them up in the app. Leave "automations" out of --data.`)
    }
  }

  const root = realish(resolve(dataDir))
  if (within(realish(resolve(cwd)), root)) throw new PolicyError('The agent working directory is inside the dsh-etude data directory; run from a workspace folder.')
  for (const token of [...argv, ...ops.flatMap(strings)]) {
    for (const candidate of pathCandidates(token)) {
      const abs = isAbsolute(candidate) ? candidate : resolve(cwd, candidate)
      if (within(realish(abs), root)) throw new PolicyError('Paths inside the dsh-etude data directory are not available to the tool.')
    }
  }

  const deletesActivity = cmd.name === 'activity off' && argv.some((a) => a === '--delete' || a.startsWith('--delete='))
  if (cmd.confirm === true || IRREVERSIBLE.includes(cmd.name) || deletesActivity) {
    const instead = INSTEAD[cmd.name] || 'Ask the user to do it in the Etude app if they want it.'
    throw new PolicyError(`\`etude ${cmd.name}\` is not available here: the agent never runs irreversible commands (deletes, resets, prunes). ${instead}`)
  }
  if (cmd.name === 'settings test-ai' && !aiGrading) {
    throw new PolicyError('`etude settings test-ai` is not available here: AI grading is off for this collection; grade answers in the chat.')
  }
  if (cmd.name === 'settings set' || cmd.name === 'settings unset') {
    const positional = argv.slice(2).filter((a) => !a.startsWith('-'))
    if (positional.some((a) => AI_KEY.test(a))) {
      throw new PolicyError(
        aiGrading
          ? 'AI grading settings (ai.*) are managed by dsh-etude: grading goes through the Etude server, which fixes the model. They cannot be changed here.'
          : 'AI grading settings (ai.*) are not available here: AI grading is off for this collection. Grade answers in the chat instead.',
      )
    }
  }

  // --yes is never needed: nothing that asks for it runs.
  const clean = argv.filter((a) => a !== '--yes' && a !== '-y')
  const dry = argv.includes('--dry-run')
  return { cmd, argv: clean, writes: cmd.writes === true && !dry }
}

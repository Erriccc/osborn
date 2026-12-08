// Run: npx tsx agent/tests/match-command.test.ts
// /match and /reach comment commands (#624): parsing, who may invoke, the edit-in-place marker.
import assert from 'node:assert/strict'
import { parseCommand, isCollaborator, MARKER, withMarker } from '../src/match-command.js'

assert.equal(parseCommand('/match'), 'match')
assert.equal(parseCommand('/reach'), 'reach')
assert.equal(parseCommand('/MATCH'), 'match')
assert.equal(parseCommand('/Reach'), 'reach')
assert.equal(parseCommand('  /match'), 'match')
assert.equal(parseCommand('thanks!\n/match\nplease'), 'match')
assert.equal(parseCommand('/match now\r\n'), 'match')
assert.equal(parseCommand('first\n/reach'), 'reach')

// Not commands.
assert.equal(parseCommand(''), null)
assert.equal(parseCommand('hello'), null)
assert.equal(parseCommand('/matches'), null)
assert.equal(parseCommand('/matcher'), null)
assert.equal(parseCommand('/reaching'), null)
assert.equal(parseCommand('please /match this'), null, 'must be the first token on a line')
assert.equal(parseCommand('> /match'), null, 'quoted line')
assert.equal(parseCommand('> quoted\n> /reach'), null)
assert.equal(parseCommand('```\n/match\n```'), null, 'code fence')
assert.equal(parseCommand('```sh\n/reach\n```\ntext'), null)
assert.equal(parseCommand('```\n/match\n```\n/reach'), 'reach', 'a command after a fence still counts')

// Only collaborators.
for (const a of ['OWNER', 'MEMBER', 'COLLABORATOR']) assert.equal(isCollaborator(a), true, a)
for (const a of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'MANNEQUIN', '', 'owner']) assert.equal(isCollaborator(a), false, a)

// Marker: first line, so a re-run finds and edits the same comment.
assert.equal(MARKER, '<!-- agent-match -->')
const out = withMarker('hello\nworld')
assert.equal(out.split('\n')[0], MARKER)
assert.ok(out.includes('hello\nworld'))
assert.equal(out.split(MARKER).length, 2, 'marker once')
console.log('match-command ok')

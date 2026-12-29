// Run: cd frontend && npx --yes tsx tests/r2-presign-subquery.test.ts
// Spec: every method x uploadId x partNumber combination. A param the verb does
// not use is refused (null), never dropped; PUT partNumber without uploadId must
// not become a whole-object PUT.
import assert from 'node:assert/strict'
import { presignSubQuery, R2_METHODS } from '../src/lib/r2-presign'

const q = (m: any, u = '', p = '') => presignSubQuery(m, u, p)
assert.deepEqual(q('GET'), [])
assert.deepEqual(q('PUT'), [])
assert.deepEqual(q('PUT', 'U', '3'), [['partNumber', '3'], ['uploadId', 'U']])
assert.deepEqual(q('POST'), [['uploads', '']])
assert.deepEqual(q('POST', 'U'), [['uploadId', 'U']])
assert.deepEqual(q('DELETE', 'U'), [['uploadId', 'U']])
assert.equal(q('PUT', 'U'), null)
assert.equal(q('PUT', '', '3'), null)
assert.equal(q('DELETE'), null)
assert.equal(q('GET', 'U'), null)
for (const m of R2_METHODS) if (m !== 'PUT') assert.equal(q(m, 'U', '3'), null, `${m} with partNumber`)
assert.equal(q('GET', '', '3'), null)
assert.equal(q('POST', '', '3'), null)
assert.equal(q('DELETE', '', '3'), null)
assert.equal(q('PUT', 'U', '0'), null)
assert.equal(q('PUT', 'U', '123456'), null)
assert.equal(q('PUT', 'x'.repeat(1025), '1'), null)
console.log('r2-presign-subquery: ok')

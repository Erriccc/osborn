import assert from 'node:assert/strict'
import { extractCode, pickCode, waitForCode } from './inbox-code'

assert.equal(extractCode('Your code is 123456.'), '123456')
assert.equal(extractCode('Order 1234567 shipped'), null)
assert.equal(extractCode('no digits'), null)
assert.equal(extractCode('x 12345 y'), null)

const now = 1_000_000
assert.equal(pickCode([{ internalDateMs: now - 5000, text: 'old 111111' }], now), null)
assert.equal(pickCode([{ internalDateMs: now - 5000, text: 'old 111111' }, { internalDateMs: now + 1000, text: 'new 222222' }, { internalDateMs: now + 500, text: 'mid 333333' }], now), '222222')

assert.equal(pickCode([{ internalDateMs: now + 1, text: 'new 222222' }, { internalDateMs: now, text: 'mid 333333' }], now, '222222'), '333333')

let calls = 0
const code = await waitForCode(Date.now() - 1000, 10000, async () => (++calls < 2 ? [] : [{ internalDateMs: Date.now(), text: 'code 654321' }]))
assert.equal(code, '654321')
assert.equal(await waitForCode(Date.now(), 1000, async () => []), null)
console.log('inbox-code tests passed')

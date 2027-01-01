const { test } = require('node:test')
const assert = require('node:assert/strict')
const { requestError } = require('../main/openkey.cjs')

test('OpenKey HTTP 502 reports temporary model-service unavailability', () => {
  const error = requestError(502)
  assert.equal(error.status, 502)
  assert.equal(
    error.message,
    "OpenKey's model service is temporarily unavailable. Try again shortly or choose another model."
  )
})

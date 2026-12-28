// A first pass for source excerpts. People still review each selection before sharing it.
const { redact } = require('../stream.cjs')
const privateName =
  /(?:^|[._ -])(?:secrets?|credentials?|passwd|passwords?|tokens?|api[-_]?keys?|private[-_]?keys?|keystore|cookies?|certificates?|id_rsa|id_ed25519)(?:$|[._ -])/i
const sensitive =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[\w-]{15,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|AKIA[A-Z\d]{16})\b|(?:api[_-]?key|password|secret|token|authorization)["']?\s*[:=]\s*["'\x60][^"'\x60\r\n]{4,}|(?:api[_-]?key|password|secret|token)\s*[:=]\s*[\w./+-]{12,}|\bBearer\s+[\w.-]{10,}|:\/\/[^/\s:@]+:[^/\s@]+@/i
const unsafe = (s) =>
  /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ufffd]/u.test(s) ||
  redact(s) !== s ||
  sensitive.test(s)

module.exports = { privateName, unsafe }

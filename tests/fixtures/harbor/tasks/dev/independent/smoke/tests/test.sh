set -eu
test ! -e /tmp/receipt.json
test ! -e /tmp/driver.yml
node - <<'NODE'
const fs = require('node:fs')
const out = process.env.GRADE_DIR || '/logs/verifier'
const file = 'answer.json'
let retries = false
try {
  retries = JSON.parse(fs.readFileSync(file, 'utf8')).retries === 2
} catch {}
fs.writeFileSync(out + '/reward.txt', retries ? '1' : '0')
fs.writeFileSync(out + '/checks.json', JSON.stringify({file: fs.existsSync(file), retries}))
NODE

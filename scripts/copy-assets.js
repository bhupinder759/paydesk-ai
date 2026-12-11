// tsc only emits .js: copy the SQL schema, policy docs and prompts next to the compiled code.
const { cpSync } = require('node:fs');
for (const p of ['src/db/schema.sql', 'src/policies/docs', 'src/agent/prompts']) {
  cpSync(p, `dist/${p}`, { recursive: true });
}

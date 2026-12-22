#!/bin/bash
set -eu
cd "$(dirname "$0")"
schema="finance_test_$(openssl rand -hex 10)"
sql() { docker exec -i infra-postgres-1 psql -X -v ON_ERROR_STOP=1 -U medusa -d medusa "$@"; }
sql -c "CREATE SCHEMA $schema"
trap 'sql -c "DROP SCHEMA $schema CASCADE"' EXIT
{ echo "SET search_path TO $schema;"; cat src/main/resources/finance.sql; } | sql
node --env-file=../app/apps/backend/.env --input-type=module - <<'JS' "$schema"
import {spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
const u=new URL(process.env.DATABASE_URL)
assert.equal(u.host,'127.0.0.1:55432')
assert.equal(u.pathname,'/medusa')
const env={...process.env,SPRING_DATASOURCE_URL:'jdbc:postgresql://'+u.host+u.pathname+'?currentSchema='+process.argv[2],
SPRING_DATASOURCE_USERNAME:decodeURIComponent(u.username),SPRING_DATASOURCE_PASSWORD:decodeURIComponent(u.password)}
delete env.DATABASE_URL
if (env.FINANCE_CONSUME==='true') {
  assert.match(env.FINANCE_TOPIC,/^relay_[a-f0-9]{32}\.payments$/)
  env.FINANCE_GROUP=process.argv[2]
  env.SPRING_KAFKA_BOOTSTRAP_SERVERS='127.0.0.1:29092'
  process.exit(spawnSync('mvn',['-q','-Dtest=DeliveryTest','test'],{env,stdio:'inherit'}).status??1)
}
for (const restart of ['no','yes']) {
  env.FINANCE_VERIFY_RESTART=restart
  const status=spawnSync('mvn',['-q','test'],{env,stdio:'inherit'}).status??1
  if(status) process.exit(status)
  console.log('PASS journal restart='+restart)
}
JS
plan=$({ echo "SET search_path TO $schema;"; cat src/test/plan.sql; } | sql)
printf '%s\n' "$plan"
grep -q 'Index Scan using finance_case_queue' <<<"$plan"

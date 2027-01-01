#!/usr/bin/env bash
set -euo pipefail
bin=/usr/lib/postgresql/15/bin
data=/tmp/lucid-pg
if [ ! -f "$data/PG_VERSION" ]; then
  "$bin/initdb" -D "$data" -U lucid --auth=trust --encoding=UTF8 --locale=C >/dev/null
fi
# Listens inside the container only.
"$bin/pg_ctl" -D "$data" -w -l /tmp/pg.log \
  -o "-c listen_addresses=127.0.0.1 -p 5432 -k /tmp -c shared_buffers=32MB -c max_connections=30" start
"$bin/psql" -h 127.0.0.1 -U lucid -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='lucid'" | grep -q 1 ||
  "$bin/createdb" -h 127.0.0.1 -U lucid lucid
export DATABASE_URL=postgres://lucid@127.0.0.1:5432/lucid
exec node dist/single.js

#!/bin/bash
set -euo pipefail
export LC_ALL=en_US.UTF-8
export LANG=en_US.UTF-8

PGDATA="/usr/local/var/postgresql@16"
LOG="/tmp/postgres-puurga.log"

echo "=== Puurga local PostgreSQL ==="

if [ -f "$PGDATA/postmaster.pid" ]; then
  OLD_PID=$(head -1 "$PGDATA/postmaster.pid" | tr -d '[:space:]')
  if ! kill -0 "$OLD_PID" 2>/dev/null; then
    echo "Removing stale postmaster.pid (PID $OLD_PID)"
    rm -f "$PGDATA/postmaster.pid"
  fi
fi

if ! pg_isready -q; then
  echo "Starting PostgreSQL..."
  pg_ctl -D "$PGDATA" -l "$LOG" start
  sleep 2
fi

pg_isready
psql postgres -c "SELECT 'PostgreSQL OK' AS status;"

# Ensure role + database from backend/.env
BACKEND_ENV="/Users/macbook/Desktop/Puurga/backend/.env"
DB_USER=postgres
DB_PASSWORD=123
DB_NAME=puurga
if [ -f "$BACKEND_ENV" ]; then
  eval "$(grep -E '^(DB_USER|DB_PASSWORD|DB_NAME)=' "$BACKEND_ENV" | sed 's/\r$//')"
fi
# strip quotes
DB_PASSWORD="${DB_PASSWORD%\"}"
DB_PASSWORD="${DB_PASSWORD#\"}"

psql postgres -v ON_ERROR_STOP=1 <<EOSQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${DB_USER}') THEN
    EXECUTE format('CREATE ROLE %I LOGIN SUPERUSER PASSWORD %L', '${DB_USER}', '${DB_PASSWORD}');
  ELSE
    EXECUTE format('ALTER ROLE %I WITH LOGIN PASSWORD %L', '${DB_USER}', '${DB_PASSWORD}');
  END IF;
END
\$\$;
EOSQL

psql postgres -tc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" | grep -q 1 \
  || psql postgres -c "CREATE DATABASE ${DB_NAME} OWNER ${DB_USER};"

echo "DB ${DB_NAME} ready. Then: cd backend && npm run migrate && npm run seed && npm run dev"

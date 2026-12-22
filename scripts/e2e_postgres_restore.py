"""Restore a Medusa PostgreSQL backup into a disposable local database."""
import json
import os
import re
import subprocess
import time
import uuid


def docker(container: str, *args: str, input_data: bytes | None = None) -> bytes:
    completed = subprocess.run(['docker', 'exec', '-i', container, *args], input=input_data,
                               capture_output=True, check=True, timeout=240)
    return completed.stdout


def table_counts(container: str, database: str) -> dict[str, int]:
    rows = docker(container, 'psql', '-U', 'medusa', '-d', database, '-Atc',
                  "SELECT schemaname||'.'||tablename FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1")
    result = {}
    for table in rows.decode().splitlines():
        schema, name = table.split('.', 1)
        if not re.fullmatch(r'[A-Za-z_][A-Za-z_0-9]*', schema) or not re.fullmatch(r'[A-Za-z_][A-Za-z_0-9]*', name):
            raise ValueError('unexpected_table_identifier')
        count = docker(container, 'psql', '-U', 'medusa', '-d', database, '-Atc',
                       f'SELECT count(*) FROM "{schema}"."{name}"').decode().strip()
        result[table] = int(count)
    return result


def main() -> int:
    container = os.getenv('COMMERCE_POSTGRES_CONTAINER', 'infra-postgres-1')
    source = os.getenv('COMMERCE_RESTORE_SOURCE_DB', 'medusa')
    if not re.fullmatch(r'[A-Za-z_][A-Za-z_0-9]*', source):
        raise SystemExit('invalid_database_name')
    target = 'commerce_restore_' + uuid.uuid4().hex[:12]
    total_started = time.perf_counter()
    backup_started = time.perf_counter()
    backup = docker(container, 'pg_dump', '-U', 'medusa', '-d', source, '-Fc')
    backup_ms = round((time.perf_counter() - backup_started) * 1000, 1)
    before = table_counts(container, source)
    restore_started = time.perf_counter()
    docker(container, 'createdb', '-U', 'medusa', target)
    try:
        docker(container, 'pg_restore', '-U', 'medusa', '-d', target, '--no-owner', '--no-privileges',
               input_data=backup)
        after = table_counts(container, target)
        restore_ms = round((time.perf_counter() - restore_started) * 1000, 1)
        passed = before == after and bool(before)
        result = {'result': 'PASS' if passed else 'FAIL', 'source_database': source,
                  'backup_bytes': len(backup), 'restored_database': target,
                  'source_tables': len(before), 'restored_tables': len(after), 'row_counts_match': before == after,
                  'backup_ms': backup_ms, 'restore_and_verify_ms': restore_ms,
                  'total_ms': round((time.perf_counter() - total_started) * 1000, 1)}
    finally:
        docker(container, 'dropdb', '-U', 'medusa', '--if-exists', target)
    print(json.dumps(result))
    return 0 if result['result'] == 'PASS' else 1


if __name__ == '__main__':
    raise SystemExit(main())

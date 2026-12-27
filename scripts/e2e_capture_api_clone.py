"""Run a synthetic Medusa capture API drill against a disposable database clone."""
from __future__ import annotations

import json
import os
import secrets
import signal
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

from e2e_capture_outbox_clone import ROOT, SOURCE, USER, docker, sql

BACKEND = ROOT / 'app/apps/backend'


def main() -> int:
    target = 'commerce_capture_api_' + uuid.uuid4().hex[:12]
    source_before = int(sql(SOURCE, 'SELECT count(*) FROM capture'))
    backup = docker('pg_dump', '-U', USER, '-d', SOURCE, '-Fc')
    docker('createdb', '-U', USER, target)
    server = None
    credential_file = None
    log_file = None
    try:
        docker('pg_restore', '-U', USER, '-d', target, '--no-owner',
               '--no-privileges', input_data=backup)
        install = ((ROOT / 'event-relay/install.sql').read_bytes() + b'\n' +
                   (ROOT / 'event-relay/install-payment-capture.sql').read_bytes())
        docker('psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction',
               '-U', USER, '-d', target, '-f', '-', input_data=install)
        cloned_before = int(sql(target, 'SELECT count(*) FROM capture'))
        email = 'capture-clone-' + uuid.uuid4().hex + '@example.invalid'
        password = secrets.token_urlsafe(24)
        webhook_secret = secrets.token_urlsafe(36)
        environment = {**os.environ,
            'DATABASE_URL': f'postgres://medusa:medusa_local_only@127.0.0.1:55432/{target}',
            'REDIS_URL': 'redis://127.0.0.1:6379',
            'EVENTS_REDIS_URL': 'redis://127.0.0.1:6379',
            'LOCKING_REDIS_URL': 'redis://127.0.0.1:6379',
            'STORE_CORS': 'http://127.0.0.1:9001',
            'ADMIN_CORS': 'http://127.0.0.1:9001',
            'AUTH_CORS': 'http://127.0.0.1:9001',
            'JWT_SECRET': secrets.token_urlsafe(36),
            'COOKIE_SECRET': secrets.token_urlsafe(36),
            'PAYMENT_WEBHOOK_SECRET': webhook_secret,
            'PORT': '9001',
            'NODE_ENV': 'development'}
        subprocess.run([str(BACKEND / 'node_modules/.bin/medusa'), 'user',
                        '-e', email, '-p', password], cwd=BACKEND,
                       env=environment, capture_output=True, check=True, timeout=120)
        with tempfile.NamedTemporaryFile(mode='w', prefix='commerce-capture-user-',
                                         suffix='.json', delete=False) as user_file:
            credential_file = Path(user_file.name)
            os.chmod(credential_file, 0o600)
            json.dump({'email': email, 'password': password}, user_file)
        environment['MEDUSA_E2E_USER_FILE'] = str(credential_file)
        publishable = sql(target, "SELECT token FROM api_key WHERE type='publishable' AND revoked_at IS NULL AND deleted_at IS NULL LIMIT 1")
        if not publishable:
            raise RuntimeError('clone_has_no_publishable_key')
        environment['PUBLISHABLE_API_KEY'] = publishable
        environment['COMMERCE_API_URL'] = 'http://127.0.0.1:9001'
        environment['PAYMENT_PROVIDER_ID'] = 'pp_payment-simulator_payment-simulator'
        environment['VERIFY_CAPTURE_OUTBOX'] = '1'
        with tempfile.NamedTemporaryFile(mode='w+b', prefix='commerce-capture-server-',
                                         delete=False) as output:
            log_file = Path(output.name)
            server = subprocess.Popen([str(BACKEND / 'node_modules/.bin/medusa'), 'develop'],
                                      cwd=BACKEND, env=environment, stdout=output,
                                      stderr=subprocess.STDOUT, start_new_session=True)
        deadline = time.monotonic() + 180
        while time.monotonic() < deadline:
            if server.poll() is not None:
                raise RuntimeError('medusa_server_exited_before_ready')
            try:
                with urllib.request.urlopen('http://127.0.0.1:9001/health', timeout=2) as response:
                    if response.status == 200:
                        break
            except (OSError, urllib.error.URLError):
                time.sleep(2)
        else:
            raise RuntimeError('medusa_server_startup_timeout')
        run = subprocess.run(['node', 'scripts/e2e-payment-webhook-processor.mjs'],
                             cwd=ROOT, env=environment, capture_output=True, text=True,
                             timeout=180)
        if run.returncode:
            diagnostic = (run.stderr + '\n' + run.stdout)[-900:]
            for secret in (password, webhook_secret, environment['DATABASE_URL'],
                           environment['JWT_SECRET'], environment['COOKIE_SECRET'],
                           publishable):
                diagnostic = diagnostic.replace(secret, '[redacted]')
            raise RuntimeError(f'capture_api_drill_failed_exit_{run.returncode}: {diagnostic}')
        report = json.loads(run.stdout.strip().splitlines()[-1])
        if report.get('result') != 'PASS' or report.get('capture_outbox_atomic_projection') is not True:
            raise RuntimeError('capture_api_drill_missing_atomic_projection')
        cloned_after = int(sql(target, 'SELECT count(*) FROM capture'))
        result = {'result': 'PASS', 'api_capture_projected_to_outbox': True,
                  'source_capture_rows_unchanged': int(sql(SOURCE, 'SELECT count(*) FROM capture')) == source_before,
                  'clone_capture_rows_added': cloned_after - cloned_before,
                  'signed_webhook_processed': report.get('inbox_processed') is True,
                  'duplicate_capture_idempotent': report.get('duplicate_capture_idempotent') is True}
        print(json.dumps(result, sort_keys=True))
        return 0 if all((result['source_capture_rows_unchanged'],
                         result['signed_webhook_processed'],
                         result['duplicate_capture_idempotent'])) else 1
    finally:
        if server and server.poll() is None:
            os.killpg(server.pid, signal.SIGTERM)
            try:
                server.wait(timeout=15)
            except subprocess.TimeoutExpired:
                os.killpg(server.pid, signal.SIGKILL)
                server.wait(timeout=10)
        if credential_file:
            credential_file.unlink(missing_ok=True)
        if log_file:
            log_file.unlink(missing_ok=True)
        docker('dropdb', '-U', USER, '--if-exists', target)


if __name__ == '__main__':
    raise SystemExit(main())

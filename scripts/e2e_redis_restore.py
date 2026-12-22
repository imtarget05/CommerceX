"""Snapshot local Medusa Redis and verify a disposable Redis restore byte-for-byte."""
import hashlib
import os
import subprocess
import tempfile
import time
import uuid
from pathlib import Path


def run(args: list[str], *, input_data: bytes | None = None, check: bool = True) -> bytes:
    completed = subprocess.run(args, input=input_data, capture_output=True, check=check, timeout=60)
    return completed.stdout


def redis_digest(container: str) -> tuple[int, str]:
    size = int(run(['docker', 'exec', container, 'redis-cli', 'DBSIZE']).decode().strip())
    keys = run(['docker', 'exec', container, 'redis-cli', '--raw', '--scan']).decode().splitlines()
    digest = hashlib.sha256()
    for key in sorted(keys):
        value = run(['docker', 'exec', container, 'redis-cli', '--raw', 'DUMP', key])
        digest.update(key.encode())
        digest.update(b'\0')
        digest.update(value[:-1] if value.endswith(b'\n') else value)
        digest.update(b'\0')
    return size, digest.hexdigest()


def main() -> int:
    source = os.getenv('COMMERCE_REDIS_CONTAINER', 'infra-redis-1')
    restore = 'commerce-redis-restore-' + uuid.uuid4().hex[:10]
    total_started = time.perf_counter()
    try:
        with tempfile.TemporaryDirectory(prefix='commerce-redis-restore-') as directory:
            path = Path(directory)
            snapshot_started = time.perf_counter()
            run(['docker', 'exec', source, 'redis-cli', 'SAVE'])
            run(['docker', 'cp', f'{source}:/data/dump.rdb', str(path / 'dump.rdb')])
            snapshot_ms = round((time.perf_counter() - snapshot_started) * 1000, 1)
            source_size, source_hash = redis_digest(source)
            restore_started = time.perf_counter()
            run(['docker', 'run', '-d', '--rm', '--name', restore,
                 '-p', '127.0.0.1::6379', '-v', f'{path}:/data', 'redis:7-alpine'])
            try:
                deadline = time.monotonic() + 10
                restored = None
                while time.monotonic() < deadline:
                    status = subprocess.run(['docker', 'exec', restore, 'redis-cli', 'PING'],
                                             capture_output=True, timeout=3)
                    if status.returncode == 0 and status.stdout.strip() == b'PONG':
                        restored = redis_digest(restore)
                        break
                    time.sleep(0.1)
                passed = restored is not None and restored == (source_size, source_hash)
                restore_ms = round((time.perf_counter() - restore_started) * 1000, 1)
                result = {'result': 'PASS' if passed else 'FAIL', 'source_keys': source_size,
                          'restored_keys': restored[0] if restored else None,
                          'digest_matches': bool(restored and restored[1] == source_hash),
                          'snapshot_bytes': (path / 'dump.rdb').stat().st_size,
                          'snapshot_ms': snapshot_ms, 'restore_and_verify_ms': restore_ms,
                          'total_ms': round((time.perf_counter() - total_started) * 1000, 1)}
            finally:
                subprocess.run(['docker', 'rm', '-f', restore], capture_output=True, timeout=15)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as error:
        result = {'result': 'FAIL', 'error': type(error).__name__}
    print(__import__('json').dumps(result))
    return 0 if result['result'] == 'PASS' else 1


if __name__ == '__main__':
    raise SystemExit(main())

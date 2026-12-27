"""Exercise capture-outbox installation on a disposable clone of local Medusa DB."""
from __future__ import annotations

import json
import subprocess
import uuid
from pathlib import Path

CONTAINER = 'infra-postgres-1'
SOURCE = 'medusa'
USER = 'medusa'
ROOT = Path(__file__).resolve().parents[1]


def docker(*args: str, input_data: bytes | None = None) -> bytes:
    return subprocess.run(['docker', 'exec', '-i', CONTAINER, *args], input=input_data,
                          capture_output=True, check=True, timeout=240).stdout


def sql(database: str, statement: str) -> str:
    return docker('psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1',
                  '-U', USER, '-d', database, '-c', statement).decode().strip()


def main() -> int:
    target = 'commerce_capture_clone_' + uuid.uuid4().hex[:12]
    movement = 'cap-clone-' + uuid.uuid4().hex
    source_before = int(sql(SOURCE, 'SELECT count(*) FROM capture'))
    backup = docker('pg_dump', '-U', USER, '-d', SOURCE, '-Fc')
    docker('createdb', '-U', USER, target)
    try:
        docker('pg_restore', '-U', USER, '-d', target, '--no-owner',
               '--no-privileges', input_data=backup)
        install = ((ROOT / 'event-relay/install.sql').read_bytes() + b'\n' +
                   (ROOT / 'event-relay/install-payment-capture.sql').read_bytes())
        docker('psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction',
               '-U', USER, '-d', target, '-f', '-', input_data=install)
        cloned_before = int(sql(target, 'SELECT count(*) FROM capture'))
        query = f"""
          BEGIN;
          INSERT INTO capture(id,amount,raw_amount,payment_id,created_at,updated_at,
                              deleted_at,created_by,metadata)
          SELECT '{movement}',c.amount,c.raw_amount,c.payment_id,now(),now(),
                 NULL,c.created_by,c.metadata
            FROM capture c JOIN payment p ON p.id=c.payment_id
            JOIN (SELECT payment_collection_id FROM order_payment_collection
                  WHERE deleted_at IS NULL GROUP BY payment_collection_id
                  HAVING count(DISTINCT order_id)=1) links
              ON links.payment_collection_id=p.payment_collection_id
           WHERE c.deleted_at IS NULL AND p.deleted_at IS NULL
             AND p.provider_id='pp_payment-simulator_payment-simulator'
             AND p.payment_session_id IS NOT NULL
           LIMIT 1;
          SELECT json_build_object(
            'capture_rows',(SELECT count(*) FROM capture WHERE id='{movement}'),
            'outbox_rows',(SELECT count(*) FROM commerce_outbox
                           WHERE business_key='payment.captured:{movement}'),
            'body',(SELECT body FROM commerce_outbox
                    WHERE business_key='payment.captured:{movement}'));
          ROLLBACK;
        """
        observed = json.loads(sql(target, query).splitlines()[-1])
        body = observed['body'] or {}
        cloned_after = int(sql(target, 'SELECT count(*) FROM capture'))
        outbox_after = int(sql(target, f"SELECT count(*) FROM commerce_outbox WHERE business_key='payment.captured:{movement}'"))
        passed = (observed['capture_rows'] == observed['outbox_rows'] == 1 and
                  body.get('event_type') == 'payment.captured' and
                  body.get('aggregate_id') == movement and
                  body.get('payload', {}).get('provider_ref') == movement and
                  cloned_after == cloned_before and outbox_after == 0)
        result = {'result': 'PASS' if passed else 'FAIL',
                  'backup_bytes': len(backup), 'cloned_capture_rows': cloned_before,
                  'capture_and_outbox_visible_together': observed['capture_rows'] == observed['outbox_rows'] == 1,
                  'rollback_removed_fixture': cloned_after == cloned_before and outbox_after == 0}
    finally:
        docker('dropdb', '-U', USER, '--if-exists', target)
    result['source_capture_rows_unchanged'] = int(sql(SOURCE, 'SELECT count(*) FROM capture')) == source_before
    print(json.dumps(result, sort_keys=True))
    return 0 if result['result'] == 'PASS' and result['source_capture_rows_unchanged'] else 1


if __name__ == '__main__':
    raise SystemExit(main())

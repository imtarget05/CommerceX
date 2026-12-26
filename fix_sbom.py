"""Verify reviewed MIT evidence. Only fill absent licenses with explicit --apply."""
import argparse
import base64
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def verify(bom, lock, evidence, directory, apply=False):
    if 'licenses' in bom:
        raise ValueError('Unexpected top-level licenses. Review component evidence separately.')
    if not evidence:
        raise ValueError('No reviewed license records')
    seen = set()
    missing = []
    for component in bom['components']:
        purl = component.get('purl')
        if purl not in evidence:
            if not component.get('licenses'):
                raise ValueError(f'Unreviewed license gap for {purl}')
            continue
        if purl in seen:
            raise ValueError(f'Duplicate reviewed component {purl}')
        seen.add(purl)
        record = evidence[purl]
        filename = record['file']
        if Path(filename).name != filename or not filename.endswith('.txt'):
            raise ValueError('Invalid license filename')
        digest = hashlib.sha256((directory / filename).read_bytes()).hexdigest()
        if digest != record['sha256']:
            raise ValueError(f'License evidence changed for {purl}')
        archive = record['archive_sha512']
        name = '/'.join(filter(None, [component.get('group'), component['name']]))
        sri = 'sha512-' + base64.b64encode(bytes.fromhex(archive)).decode()
        entries = [entry for path, entry in lock['packages'].items()
                   if path.endswith('node_modules/' + name)
                   and entry.get('version') == component['version']]
        if (not entries or any(entry.get('integrity') != sri for entry in entries)
                or {'alg': 'SHA-512', 'content': archive} not in component['hashes']):
            raise ValueError(f'Archive mismatch for {purl}')
        if not component.get('licenses'):
            missing.append(component)
        elif component['licenses'] != [{'license': {'id': 'MIT'}}]:
            raise ValueError(f'License conflict for {purl}')
    if seen != set(evidence):
        raise ValueError('Reviewed components absent from SBOM')
    if missing and not apply:
        raise ValueError('Missing reviewed licenses. Run with --apply after review.')
    for component in missing:
        component['licenses'] = [{'license': {'id': 'MIT'}}]
    return len(missing)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    path = ROOT / 'app/SBOM.cdx.json'
    bom = json.loads(path.read_text())
    lock = json.loads((ROOT / 'app/package-lock.json').read_text())
    records = json.loads((ROOT / 'scripts/reviewed-mit-licenses.json').read_text())
    count = verify(bom, lock, records, ROOT / 'THIRD_PARTY_LICENSES', args.apply)
    if count:
        path.write_text(json.dumps(bom, indent=2) + '\n')
    print(f'{len(records)} reviewed license records verified, {count} filled')


if __name__ == '__main__':
    main()

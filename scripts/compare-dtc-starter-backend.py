"""Compare tracked CommerceX backend files with one pinned DTC starter snapshot."""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
from pathlib import Path

STARTER_COMMIT = '2d111f3161e210a6d2fa807044d1ec0200cf665e'
STARTER_PREFIX = 'apps/backend/'
PORTFOLIO_PREFIX = 'app/apps/backend/'


def tracked(root: Path, commit: str, prefix: str) -> set[str]:
    names = subprocess.check_output(['git', '-C', str(root), 'ls-tree', '-r', '--name-only', '-z', commit])
    return {name.decode('utf-8')[len(prefix):] for name in names.split(b'\0')
            if name and name.decode('utf-8').startswith(prefix)}


def sha256(root: Path, commit: str, path: str) -> str:
    contents = subprocess.check_output(['git', '-C', str(root), 'show', f'{commit}:{path}'])
    return hashlib.sha256(contents).hexdigest()


def compare(starter: Path, portfolio: Path, portfolio_ref: str = 'HEAD') -> dict:
    actual = subprocess.check_output(['git', '-C', str(starter), 'rev-parse', 'HEAD'], text=True).strip()
    if actual != STARTER_COMMIT:
        raise ValueError('unexpected_dtc_starter_commit')
    portfolio_commit = subprocess.check_output(
        ['git', '-C', str(portfolio), 'rev-parse', '--verify', f'{portfolio_ref}^{{commit}}'],
        text=True).strip()
    upstream = tracked(starter, STARTER_COMMIT, STARTER_PREFIX)
    current = tracked(portfolio, portfolio_commit, PORTFOLIO_PREFIX)
    common = upstream & current
    identical = []
    modified = []
    for name in sorted(common):
        upstream_hash = sha256(starter, STARTER_COMMIT, STARTER_PREFIX + name)
        current_hash = sha256(portfolio, portfolio_commit, PORTFOLIO_PREFIX + name)
        if upstream_hash == current_hash:
            identical.append(name)
        else:
            modified.append({'path': name, 'starter_sha256': upstream_hash,
                             'portfolio_sha256': current_hash})
    return {
        'upstream_url': 'https://github.com/medusajs/dtc-starter',
        'upstream_commit': actual,
        'portfolio_commit': portfolio_commit,
        'scope': 'tracked apps/backend paths only at pinned commits; selected snapshot comparison, not an authorship audit',
        'counts': {'starter': len(upstream), 'portfolio': len(current),
                   'common': len(common), 'identical': len(identical),
                   'modified': len(modified), 'starter_only': len(upstream - current),
                   'portfolio_only': len(current - upstream)},
        'identical': identical,
        'modified': modified,
        'starter_only': sorted(upstream - current),
        'portfolio_only': sorted(current - upstream),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--starter-checkout', required=True, type=Path)
    parser.add_argument('--portfolio-root', type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument('--portfolio-commit', default='HEAD',
                        help='CommerceX commit to compare (default: HEAD)')
    args = parser.parse_args()
    print(json.dumps(compare(args.starter_checkout.resolve(), args.portfolio_root.resolve(),
                             args.portfolio_commit),
                     sort_keys=True, indent=2))


if __name__ == '__main__':
    main()

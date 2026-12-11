#!/usr/bin/env python3
"""Offline staging library. Never execute extracted code or change live releases."""
import gzip
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import tarfile
import tempfile

MAX_PAIR = 100 * 1024 * 1024
MAX_EXPANDED = 750 * 1024 * 1024
MAX_TAR = 1024 * 1024 * 1024
MAX_FILE = 128 * 1024 * 1024
MAX_ENTRIES = 80000


def regular(path, cap):
    s = path.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or s.st_size <= 0 or s.st_size > cap:
        raise ValueError('FileRejected')
    return s


def digest(path, cap):
    s = regular(path, cap)
    h = hashlib.sha256()
    count = 0
    with path.open('rb') as source:
        while True:
            b = source.read(1024 * 1024)
            if not b:
                break
            count += len(b)
            if count > cap:
                raise ValueError('FileRejected')
            h.update(b)
    if count != s.st_size:
        raise ValueError('FileChanged')
    return {'bytes': count, 'sha256': h.hexdigest()}


class LimitedReader:
    def __init__(self, stream, cap):
        self.stream, self.cap, self.count = stream, cap, 0

    def read(self, n=-1):
        if n < 0 or n > 1024 * 1024:
            raise ValueError('ArchiveMetadataLimit')
        n = min(n, self.cap - self.count + 1)
        result = self.stream.read(n)
        self.count += len(result)
        if self.count > self.cap:
            raise ValueError('ArchiveExpansionLimit')
        return result


class BoundedTarInfo(tarfile.TarInfo):
    # tarfile's stream layer otherwise assembles large PAX records before yielding
    # an entry. Bound metadata BEFORE the standard parser allocates that record.
    def _proc_pax(self, archive):
        if self.size > 65536:
            raise ValueError('ArchiveMetadataLimit')
        return super()._proc_pax(archive)

    def _proc_gnulong(self, archive):
        if self.size > 8192:
            raise ValueError('ArchiveMetadataLimit')
        return super()._proc_gnulong(archive)


def extract(payload, target, budget):
    names, links = set(), []
    with gzip.open(payload, 'rb') as compressed:
        reader = LimitedReader(compressed, MAX_TAR)
        with tarfile.open(fileobj=reader, mode='r|', tarinfo=BoundedTarInfo) as archive:
            for item in archive:
                budget['entries'] += 1
                if budget['entries'] > MAX_ENTRIES or len(item.name) > 4096 or '\\' in item.name:
                    raise ValueError('ArchiveEntryLimit')
                name = PurePosixPath(item.name)
                if name.is_absolute() or '..' in name.parts or any(p.startswith('.env') for p in name.parts):
                    raise ValueError('ArchivePathRejected')
                if str(name) == '.' and item.isdir():
                    continue
                if str(name) == '.' or str(name) in names or item.sparse:
                    raise ValueError('ArchiveDuplicateOrSparse')
                names.add(str(name))
                out = target.joinpath(*name.parts)
                if item.isdir():
                    out.mkdir(parents=True, exist_ok=True, mode=0o700)
                elif item.issym():
                    link = PurePosixPath(item.linkname)
                    if link.is_absolute() or '\\' in item.linkname or len(item.linkname) > 4096:
                        raise ValueError('ArchiveLinkRejected')
                    resolved = Path(os.path.abspath(out.parent / item.linkname))
                    if not resolved.is_relative_to(target) or resolved == target:
                        raise ValueError('ArchiveLinkRejected')
                    links.append((out, item.linkname))
                elif item.isfile():
                    if item.size < 0 or item.size > MAX_FILE:
                        raise ValueError('ArchiveFileLimit')
                    budget['bytes'] += item.size
                    if budget['bytes'] > MAX_EXPANDED:
                        raise ValueError('ArchiveExpansionLimit')
                    out.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                    with archive.extractfile(item) as src, out.open('xb') as dst:
                        copied = 0
                        while True:
                            b = src.read(min(1024 * 1024, item.size - copied + 1))
                            if not b:
                                break
                            copied += len(b)
                            if copied > item.size:
                                raise ValueError('ArchiveSizeMismatch')
                            dst.write(b)
                        if copied != item.size:
                            raise ValueError('ArchiveSizeMismatch')
                    out.chmod(0o700 if item.mode & 0o111 else 0o600)
                else:
                    raise ValueError('ArchiveTypeRejected')
        # Consume the remainder to enforce the gzip CRC and bound trailing streams.
        while reader.read(1024 * 1024):
            pass
    # No file writes traverse links: create and resolve them only after all files.
    for out, link in links:
        if any(p.is_symlink() for p in out.parents if p != target and p.is_relative_to(target)):
            raise ValueError('ArchiveLinkParent')
        out.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        out.symlink_to(link)
    for out, _ in links:
        if not out.resolve(strict=True).is_relative_to(target):
            raise ValueError('ArchiveLinkChain')


def stage_pair(inbox, staging, approval, now):
    """Only call with a verified durable approval; library paths are fixed by receiver."""
    clock = now if callable(now) else lambda: now
    inbox, staging = Path(inbox), Path(staging)
    for directory in [inbox, staging]:
        s = directory.lstat()
        if not stat.S_ISDIR(s.st_mode) or s.st_uid != os.getuid() or s.st_mode & 0o077:
            raise ValueError('PrivateDirectoryRequired')
    if (approval.get('status') != 'approved' or approval.get('expiresAt', 0) <= clock()
            or not re.fullmatch('[a-f0-9]{32}', approval.get('requestId', ''))
            or not re.fullmatch('[a-f0-9]{64}', approval.get('releaseDigest', ''))):
        raise ValueError('ApprovalRejected')
    if set(p.name for p in inbox.iterdir()) != {'api', 'web', 'plan.json'}:
        raise ValueError('InboxRejected')
    raw = inbox / 'plan.json'
    if digest(raw, 16384)['sha256'] != approval['releaseDigest']:
        raise ValueError('ApprovalDigestMismatch')
    plan = json.loads(raw.read_bytes())
    if plan.get('executionEnabled') is not False or plan.get('purpose') != 'competition-release-plan-only':
        raise ValueError('PlanRejected')
    units = plan.get('units')
    if not isinstance(units, list) or len(units) != 2 or [u.get('unit') for u in units] != ['api', 'web']:
        raise ValueError('PairRejected')
    total = raw.stat().st_size
    for i, unit in enumerate(units):
        kind = unit['unit']
        directory = inbox / kind
        if directory.is_symlink() or not directory.is_dir() or set(p.name for p in directory.iterdir()) != {'runtime.tar.gz', 'runtime-manifest.json'}:
            raise ValueError('InboxRejected')
        repo = 'gduf-community/' + ('competition-Q-A-website' if kind == 'api' else 'ai-data-competitions-ui')
        if (unit.get('repository') != repo or not re.fullmatch('[a-f0-9]{40}', unit.get('sourceSha', ''))
                or unit.get('companionSha') != units[1-i].get('sourceSha')):
            raise ValueError('PairRejected')
        for filename, field, cap in [('runtime.tar.gz', 'payload', MAX_PAIR), ('runtime-manifest.json', 'manifest', 16384)]:
            actual = digest(directory / filename, cap)
            if actual != unit.get(field):
                raise ValueError('PayloadMismatch')
            total += actual['bytes']
        m = json.loads((directory / 'runtime-manifest.json').read_bytes())
        expected = dict(version=1, unit=kind, repository=repo, sha=unit['sourceSha'], companionSha=unit['companionSha'],
                        payloadSha256=unit['payload']['sha256'], lockSha256=unit.get('lockSha256'),
                        node='v22.24.0', platform='linux', arch='x64', server='build/api/server.js' if kind == 'api' else 'server.js')
        if not re.fullmatch('[a-f0-9]{64}', unit.get('lockSha256', '')) or any(m.get(k) != v for k, v in expected.items()):
            raise ValueError('ManifestRejected')
    if total > MAX_PAIR or shutil.disk_usage(staging).free < MAX_EXPANDED + 512 * 1024 * 1024:
        raise ValueError('CapacityRejected')
    dest = staging / approval['requestId']
    if dest.exists() or dest.is_symlink():
        raise ValueError('StageAlreadyExists')
    # Per-root lock, exclusive creation. Never automatically recover a crash lock.
    lock = staging / 'lock'
    fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    os.close(fd)
    temporary = None
    published = False
    complete = False
    try:
        temporary = Path(tempfile.mkdtemp(prefix='.stage-', dir=staging))
        budget = {'bytes': 0, 'entries': 0}
        for unit in units:
            target = temporary / unit['unit']
            target.mkdir(mode=0o700)
            extract(inbox / unit['unit'] / 'runtime.tar.gz', target, budget)
            server = target / ('build/api/server.js' if unit['unit'] == 'api' else 'server.js')
            if not server.is_file() or not (target / 'ecs-start.mjs').is_file():
                raise ValueError('EntrypointMissing')
        if approval['expiresAt'] <= clock():
            raise ValueError('ApprovalExpired')
        # Files and directories are fsynced before publishing the staging receipt.
        for current, dirs, files in os.walk(temporary, followlinks=False):
            for name in files:
                file = Path(current) / name
                if file.is_symlink():
                    continue
                with file.open('rb') as handle:
                    os.fsync(handle.fileno())
            fd = os.open(current, os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        receipt = {'requestId': approval['requestId'], 'releaseDigest': approval['releaseDigest'],
                   'staged': True, 'productionExecutionAllowed': False, 'expandedBytes': budget['bytes']}
        (temporary / 'staging-receipt.json').write_text(json.dumps(receipt) + '\n')
        (temporary / 'staging-receipt.json').chmod(0o600)
        with (temporary / 'staging-receipt.json').open('rb') as handle:
            os.fsync(handle.fileno())
        fd = os.open(temporary, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        if dest.exists() or dest.is_symlink():
            raise ValueError('StageAlreadyExists')
        temporary.rename(dest)
        published = True
        temporary = None
        fd = os.open(staging, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        complete = True
        return receipt
    finally:
        if temporary is not None:
            shutil.rmtree(temporary)
        if not published or complete:
            lock.unlink()

if __name__ == '__main__':
    import sys
    try:
        if os.getuid() != 0 or len(sys.argv) != 2 or not re.fullmatch('[a-f0-9]{32}', sys.argv[1]):
            raise ValueError()
        raw = sys.stdin.buffer.read(4097)
        if len(raw) > 4096:
            raise ValueError()
        approval = json.loads(raw)
        if approval.get('requestId') != sys.argv[1]:
            raise ValueError()
        import time
        result = stage_pair(Path('/var/lib/competition-release/inbox') / sys.argv[1],
                            '/var/lib/competition-release/staged', approval, lambda: int(time.time()))
        print(json.dumps(result))
    except Exception:
        print('ReleaseStageRejected', file=sys.stderr)
        sys.exit(1)

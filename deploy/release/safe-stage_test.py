import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('stage', Path(__file__).with_name('safe-stage.py'))
stage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stage)


def h(b):
    return hashlib.sha256(b).hexdigest()


class StageTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.inbox = self.root / 'inbox'
        self.out = self.root / 'out'
        self.inbox.mkdir(mode=0o700)
        self.out.mkdir(mode=0o700)
        self.approval = dict(status='approved', expiresAt=500, requestId='a'*32)

    def tearDown(self):
        self.tmp.cleanup()

    def fixture(self, extra=None):
        units = []
        for kind, sha, peer in [('api', 'b'*40, 'c'*40), ('web', 'c'*40, 'b'*40)]:
            directory = self.inbox / kind
            directory.mkdir(mode=0o700)
            server = 'build/api/server.js' if kind == 'api' else 'server.js'
            with tarfile.open(directory / 'runtime.tar.gz', 'w:gz') as archive:
                for name in [server, 'ecs-start.mjs']:
                    item = tarfile.TarInfo(name); item.size = 9
                    archive.addfile(item, io.BytesIO(b'synthetic'))
                if kind == 'api' and extra:
                    extra(archive)
            payload = (directory / 'runtime.tar.gz').read_bytes()
            repo = 'gduf-community/' + ('competition-Q-A-website' if kind == 'api' else 'ai-data-competitions-ui')
            manifest = dict(version=1, unit=kind, repository=repo, sha=sha, companionSha=peer,
                            payloadSha256=h(payload), lockSha256='d'*64, node='v22.23.3', platform='linux', arch='x64', server=server)
            raw = json.dumps(manifest).encode()
            (directory / 'runtime-manifest.json').write_bytes(raw)
            units.append(dict(unit=kind, repository=repo, sourceSha=sha, companionSha=peer, lockSha256='d'*64,
                              payload=dict(bytes=len(payload), sha256=h(payload)), manifest=dict(bytes=len(raw), sha256=h(raw))))
        plan = json.dumps(dict(units=units, executionEnabled=False, purpose='competition-release-plan-only')).encode()
        (self.inbox / 'plan.json').write_bytes(plan)
        self.approval['releaseDigest'] = h(plan)

    def test_valid_and_no_overwrite(self):
        self.fixture()
        self.assertFalse(stage.stage_pair(self.inbox, self.out, self.approval, 100)['productionExecutionAllowed'])
        self.assertEqual((self.out / ('a'*32) / 'api' / 'ecs-start.mjs').stat().st_mode & 0o777, 0o600)
        with self.assertRaisesRegex(ValueError, 'AlreadyExists'):
            stage.stage_pair(self.inbox, self.out, self.approval, 100)

    def bad_entry(self, name, kind=tarfile.REGTYPE, link=''):
        def add(archive):
            item = tarfile.TarInfo(name); item.type = kind; item.linkname = link
            archive.addfile(item, io.BytesIO(b''))
        self.fixture(add)
        with self.assertRaises((ValueError, FileExistsError, FileNotFoundError, RuntimeError)):
            stage.stage_pair(self.inbox, self.out, self.approval, 100)
        self.assertEqual(list(self.out.iterdir()), [])

    def test_traversal(self): self.bad_entry('../escape')
    def test_absolute(self): self.bad_entry('/escape')
    def test_symlink_escape(self): self.bad_entry('escape', tarfile.SYMTYPE, '../../escape')
    def test_link_parent(self):
        def add(archive):
            for name, link in [('a', 'build'), ('a/b', '../ecs-start.mjs')]:
                item=tarfile.TarInfo(name); item.type=tarfile.SYMTYPE; item.linkname=link; archive.addfile(item)
        self.fixture(add)
        with self.assertRaises((ValueError, FileExistsError)):
            stage.stage_pair(self.inbox,self.out,self.approval,100)
    def test_hardlink(self): self.bad_entry('hard', tarfile.LNKTYPE, 'ecs-start.mjs')
    def test_device(self): self.bad_entry('device', tarfile.CHRTYPE)
    def test_duplicate(self): self.bad_entry('ecs-start.mjs')
    def test_secret_file(self): self.bad_entry('.env.local')
    def test_hash_binding(self):
        self.fixture(); (self.inbox/'plan.json').write_bytes(b'{}')
        with self.assertRaisesRegex(ValueError, 'DigestMismatch'): stage.stage_pair(self.inbox,self.out,self.approval,100)
    def test_expired(self):
        self.fixture()
        with self.assertRaisesRegex(ValueError,'ApprovalRejected'): stage.stage_pair(self.inbox,self.out,self.approval,501)
    def test_expansion_bomb(self):
        self.fixture(); old=stage.MAX_TAR; stage.MAX_TAR=512
        try:
            with self.assertRaisesRegex(ValueError,'ExpansionLimit'): stage.stage_pair(self.inbox,self.out,self.approval,100)
        finally: stage.MAX_TAR=old
        self.assertEqual(list(self.out.iterdir()),[])
    def test_private_root_and_concurrent_lock(self):
        self.fixture(); (self.out/'lock').write_text('held')
        with self.assertRaises(FileExistsError): stage.stage_pair(self.inbox,self.out,self.approval,100)
        self.assertEqual((self.out/'lock').read_text(),'held')
        self.out.chmod(0o755)
        with self.assertRaisesRegex(ValueError,'PrivateDirectory'): stage.stage_pair(self.inbox,self.out,self.approval,100)

    def test_pax_metadata_allocation_bound(self):
        def add(archive):
            item = tarfile.TarInfo('metadata'); item.pax_headers = {'comment': 'x' * (2 * 1024 * 1024)}
            archive.addfile(item, io.BytesIO(b''))
        self.fixture(add)
        with self.assertRaisesRegex(ValueError, 'MetadataLimit'):
            stage.stage_pair(self.inbox,self.out,self.approval,100)
        self.assertEqual(list(self.out.iterdir()), [])

    def test_expiry_rechecked_before_publication(self):
        self.fixture(); ticks = iter([100, 501])
        with self.assertRaisesRegex(ValueError,'ApprovalExpired'):
            stage.stage_pair(self.inbox,self.out,self.approval,lambda: next(ticks))
        self.assertEqual(list(self.out.iterdir()), [])

    def test_uncertain_publish_keeps_recovery_lock(self):
        from unittest.mock import patch
        self.fixture(); original = os.fsync
        def failing_fsync(fd):
            if (self.out / ('a'*32)).exists():
                raise OSError('synthetic disk failure')
            return original(fd)
        with patch.object(stage.os, 'fsync', failing_fsync):
            with self.assertRaises(OSError):
                stage.stage_pair(self.inbox,self.out,self.approval,100)
        self.assertTrue((self.out / 'lock').is_file())

if __name__ == '__main__': unittest.main()

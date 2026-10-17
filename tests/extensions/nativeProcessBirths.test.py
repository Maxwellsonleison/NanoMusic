"""Diagnostic parser/identity checks; no product behavior or RSS threshold changes."""
import importlib.util, os, pathlib, unittest
root=pathlib.Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('births',root/'scripts/extensions/theme-process-births.py')
births=importlib.util.module_from_spec(spec);spec.loader.exec_module(births)
class ProcessBirths(unittest.TestCase):
 def test_ls_allowlist_excludes_tokens_and_environment(self):
  data=births.parse_ls('"pid"=12\n"LSDisplayName"="Player Web Content"\n"LSAuditToken"="secret"\n"Environment"="secret"\n"LSApplicationMemberCoalitionIDKey"=771')
  self.assertEqual(data,{'pid':12,'LSDisplayName':'Player Web Content','LSApplicationMemberCoalitionIDKey':771})
 def test_missing_registration_does_not_invent_identity(self):
  self.assertEqual(births.parse_ls('not registered'),{})
 def test_birth_identity_is_stable_and_distinct_from_parent(self):
  a=births.process_identity(os.getpid());b=births.process_identity(os.getpid())
  self.assertEqual(a['birthKey'],b['birthKey']);self.assertEqual(a['pid'],os.getpid());self.assertEqual(a['ppid'],os.getppid());self.assertGreater(a['birthSec'],0)
 def test_nonexistent_pid_remains_unresolved(self):
  self.assertIsNone(births.process_identity(2147483647))
if __name__=='__main__':unittest.main()

"""Real-format hazards: singular groups, complete coverage, allocator frames and reused histories."""
import pathlib,importlib.util,unittest
repo=pathlib.Path(__file__).resolve().parents[2];spec=importlib.util.spec_from_file_location('analysis',repo/'scripts/extensions/stack16-analysis.py');a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
class StackAnalysis(unittest.TestCase):
 def test_singular_and_plural_groups_preserve_counts(self):
  text='1 call for 16384 bytes:\n0   com.apple.JavaScriptCore   [address] JSC::LocalAllocator::allocateSlowCase + 1\n\n2 calls for 32768 bytes:\n0   com.apple.CoreText   [address] TFont::InitShapingGlyphs() const + 2\n\nBinary Images:\n'
  groups=a.parse_live_groups(text);self.assertEqual(sum(g['count']for g in groups),3);self.assertEqual([g['family']for g in groups],['JavaScriptCore','CoreText/font'])
 def test_unavailable_output_is_not_zero(self):
  with self.assertRaises(ValueError):a.parse_live_groups('Stack logging unavailable')
 def test_truncated_nonsequential_stack_rejected(self):
  with self.assertRaises(ValueError):a.parse_live_groups('1 call for 16384 bytes:\n1   JavaScriptCore   [address] JSC::allocate + 1\n')
 def test_actual_block_distribution_must_reconcile(self):
  text='All zones: 50 nodes malloced - Sizes: 16KB[2]\n[address]: non-object (16384 bytes)\n'
  with self.assertRaises(ValueError):a.parse_actual_blocks(text)
 def test_last_event_prevents_reused_address_misattribution(self):
  x=a.parse_last_history('ALLOC [address] [size=32]: (com.apple.HIServices) _RegisterApplication\nFREE [address]\nALLOC [address] [size=32]: other source\n');self.assertFalse(x['lastIncludesHIServicesRegistration']);self.assertTrue(x['stillAllocatedInHistory']);self.assertFalse(a.parse_last_history('ALLOC [address] [size=32]: source\nFREE [address]\n')['stillAllocatedInHistory'])
 def test_allocator_library_does_not_override_specific_caller(self):
  frames=[{'module':'com.apple.JavaScriptCore','symbol':'pas_msl_malloc_logging_slow + 1'},{'module':'com.apple.JavaScriptCore','symbol':'bmalloc_allocate + 2'},{'module':'com.apple.WebCore','symbol':'WebCore::Element::create + 3'}];self.assertEqual(a.family_for_frames(frames),'WebCore')
if __name__=='__main__':unittest.main()

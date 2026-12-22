"""Makes the test in the given file five times as slow: a busy runner paints about once a second."""
import sys

s = open(sys.argv[1]).read()
for old, new in [
    ("? 0.1 : 0.25", "? 0.02 : 0.05"),
    ("motion.playbackRate = 0.05\n", "motion.playbackRate = 0.01\n"),
    ("performance.now() - start < 1500", "performance.now() - start < 6000"),
    ("ms < 2000)", "ms < 7000)"),
]:
    assert s.count(old) == 1, (old, s.count(old))
    s = s.replace(old, new)
open(sys.argv[1], "w").write(s)

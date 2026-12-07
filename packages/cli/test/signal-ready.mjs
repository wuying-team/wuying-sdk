// Test-only preload: synchronize signals with handler installation, not wall time.
const timer = setInterval(() => {
  if (process.listenerCount('SIGTERM') > 0) {
    clearInterval(timer);
    process.stderr.write('WUYING_TEST_SIGNAL_READY\n');
  }
}, 5);
timer.unref();

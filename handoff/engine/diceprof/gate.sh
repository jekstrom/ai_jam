#!/usr/bin/env bash
cd /workspace/repos/ai_jam-spike
fail=0
for c in lint lint:toolchain typecheck test test:fuzz schemas:check content:validate build package test:e2e; do
  echo "=== START $c $(date +%H:%M:%S)"
  npm run "$c" > "/tmp/diceprof/gate-$c.log" 2>&1
  code=$?
  echo "=== END $c exit=$code $(date +%H:%M:%S)"
  if [ "$code" -ne 0 ]; then fail=1; tail -25 "/tmp/diceprof/gate-$c.log"; fi
done
echo "GATE DONE fail=$fail"
exit $fail

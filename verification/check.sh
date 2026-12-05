#!/bin/sh
# Runs z3 on each SMT-LIB file given and exits 0 only if every query is unsat
# (the negated claim has no model, so the claim holds under its assumptions).
# Usage: sh verification/check.sh verification/INV-004.smt2 [...]
status=0
for f in "$@"; do
  out=$(z3 -T:600 "$f" 2>&1)
  if [ "$out" = "unsat" ]; then
    echo "PROVED $f"
  else
    echo "NOT PROVED $f: $out"
    status=1
  fi
done
exit $status

; INV-008: scoreScriptLint score lies in [0, 10] and saturates at 0 iff
; 3 * errors + warnings >= 10, for all integer errors >= 0, warnings >= 0.
; Code: src/evaluator-pii-lint.ts:914-926, scoreScriptLint():
;   const errors = allFindings.filter((f) => f.severity === "error").length;
;   const warnings = allFindings.filter((f) => f.severity === "warning").length;
;   score = Math.max(0, 10 - errors * 3 - warnings);
;   score: Math.max(0, Math.min(10, Math.round(score)))
; Scope: all integers errors >= 0, warnings >= 0 (QF_LIA). Mutation check:
; changing the base score 10 to 9 flips the query from unsat to sat.
(set-logic QF_LIA)
(declare-const errors Int)
(declare-const warnings Int)
(declare-const p Int)
(declare-const raw Int)
(declare-const out Int)
(assert (>= errors 0))
(assert (>= warnings 0))
(assert (= p (+ (* 3 errors) warnings)))
(assert (= raw (ite (>= (- 10 p) 0) (- 10 p) 0)))
(assert (= out (ite (< raw 0) 0 (ite (> raw 10) 10 raw))))
(assert (not (and (>= out 0) (<= out 10) (= (>= p 10) (= out 0))))) ; negated claim
(check-sat)

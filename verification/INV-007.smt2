; INV-007: scoreToGrade(score) is monotonic and maps every score to a valid
; grade rank in [0, 4] (F=0, D=1, C=2, B=3, A=4).
; Code: src/eval/summary.ts:35-41, scoreToGrade():
;   if (score >= 90) return "A"; -> 4
;   if (score >= 80) return "B"; -> 3
;   if (score >= 65) return "C"; -> 2
;   if (score >= 50) return "D"; -> 1
;   return "F";                  -> 0
; Scope: all finite real numbers (QF_LRA). Mutation check: inverting the
; >= 90 / >= 80 branch ranks flips the query from unsat to sat.
(set-logic QF_LRA)
(declare-const s1 Real)
(declare-const s2 Real)
(declare-const r1 Real)
(declare-const r2 Real)
(assert (= r1 (ite (>= s1 90.0) 4.0 (ite (>= s1 80.0) 3.0 (ite (>= s1 65.0) 2.0 (ite (>= s1 50.0) 1.0 0.0))))))
(assert (= r2 (ite (>= s2 90.0) 4.0 (ite (>= s2 80.0) 3.0 (ite (>= s2 65.0) 2.0 (ite (>= s2 50.0) 1.0 0.0))))))
(assert (>= s1 s2))
(assert (or (< r1 0.0) (> r1 4.0) (< r2 0.0) (> r2 4.0) (< r1 r2))) ; negated claim
(check-sat)

; INV-016: the provider score Math.round((passedChecks / checkCount) * 100) lies in [0, 100].
; Code: src/eval/providers/portability/v1/index.ts:494-497:
;   score: raw.checkCount === 0 ? 100 : Math.round((raw.passedChecks / raw.checkCount) * 100)
;   passedChecks: checks.filter((c) => c.passed).length (line 455)
; Assumptions:
;   A1  0 <= passedChecks <= checkCount   (passedChecks counts a subset of the checks)
;   A2  checkCount > 0                    (the checkCount === 0 branch returns 100 before the division)
; Math.round(x) is the integer r with r - 0.5 <= x < r + 0.5.
; Scope: all integers passedChecks, checkCount; exact reals for the quotient.
; Mutation check: removing the upper bound of A1 (passedChecks <= checkCount) flips unsat -> sat.
(declare-const passed Int)
(declare-const count Int)
(declare-const x Real)
(declare-const r Int)
(assert (>= passed 0))                                          ; A1 lower bound
(assert (<= passed count))                                      ; A1 upper bound
(assert (> count 0))                                            ; A2
(assert (= (* x (to_real count)) (* 100.0 (to_real passed))))
(assert (<= (- (to_real r) 0.5) x))
(assert (< x (+ (to_real r) 0.5)))
(assert (or (< r 0) (> r 100)))                                 ; negated claim
(check-sat)

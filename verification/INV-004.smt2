; INV-004: overallScore = Math.round((sumScore / sumMax) * 100) lies in [0, 100].
; Code: src/evaluator-fix.ts, summarizeScores():
;   const sumScore = categories.reduce((s, c) => s + c.score, 0);   -> sumScore
;   const sumMax   = categories.reduce((s, c) => s + c.max, 0);     -> sumMax
;   const overallScore = Math.round((sumScore / sumMax) * 100);     -> r
; Assumptions (preconditions the function relies on and does not check):
;   A1  0 <= sumScore            (every category score is >= 0)
;   A2  sumScore <= sumMax       (every category score is <= its max)
;   A3  sumMax > 0               (at least one category has a positive max)
; Math.round(x) is the integer r with r - 0.5 <= x < r + 0.5.
; The query asserts the assumptions and the NEGATION of the claim; unsat = proved.
(declare-const sumScore Real)
(declare-const sumMax Real)
(declare-const x Real)
(declare-const r Int)
(assert (>= sumScore 0.0))                 ; A1
(assert (<= sumScore sumMax))              ; A2
(assert (> sumMax 0.0))                    ; A3
(assert (= (* x sumMax) (* 100.0 sumScore))) ; x = sumScore / sumMax * 100
(assert (<= (- (to_real r) 0.5) x))
(assert (< x (+ (to_real r) 0.5)))
(assert (or (< r 0) (> r 100)))            ; negated claim
(check-sat)

; INV-011: bodyLengthPoints(words) is non-increasing on the long-body slope
; (1500, 4500]: 1500 < w1 <= w2 <= 4500 implies bodyLengthPoints(w1) >= bodyLengthPoints(w2).
; Code: src/evaluator-scorers.ts:254-264, bodyLengthPoints():
;   if (words <= BODY_WORDS_ZERO) {
;     return (4 * (BODY_WORDS_ZERO - words)) / (BODY_WORDS_ZERO - BODY_WORDS_IDEAL_MAX);
;   }
;   (BODY_WORDS_IDEAL_MAX = 1500, BODY_WORDS_ZERO = 4500)
; Scope: all finite reals in (1500, 4500] (QF_LRA). Mutation check: reversing
; (4500.0 - w1) to (w1 - 4500.0) flips the query from unsat to sat.
(set-logic QF_LRA)
(declare-const w1 Real)
(declare-const w2 Real)
(declare-const p1 Real)
(declare-const p2 Real)
(assert (> w1 1500.0))
(assert (<= w1 w2))
(assert (<= w2 4500.0))
(assert (= p1 (/ (* 4.0 (- 4500.0 w1)) 3000.0)))
(assert (= p2 (/ (* 4.0 (- 4500.0 w2)) 3000.0)))
(assert (< p1 p2)) ; negated monotonicity claim
(check-sat)

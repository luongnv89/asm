; INV-010: bodyLengthPoints(words) returns a value in [0, 4] for every finite
; real word count.
; Code: src/evaluator-scorers.ts:254-264, bodyLengthPoints():
;   BODY_WORDS_MIN = 120, BODY_WORDS_IDEAL_MAX = 1500, BODY_WORDS_ZERO = 4500
;   if (words < 60) return 0;
;   if (words < 120) return 2;
;   if (words <= 1500) return 4;
;   if (words <= 4500) return (4 * (4500 - words)) / (4500 - 1500);
;   return 0;
; Scope: all finite real numbers (QF_LRA). Mutation check: changing the slope
; numerator factor 4.0 to 5.0 flips the query from unsat to sat.
(set-logic QF_LRA)
(declare-const words Real)
(declare-const pts Real)
(assert (= pts
  (ite (< words 60.0) 0.0
  (ite (< words 120.0) 2.0
  (ite (<= words 1500.0) 4.0
  (ite (<= words 4500.0) (/ (* 4.0 (- 4500.0 words)) 3000.0) 0.0))))))
(assert (or (< pts 0.0) (> pts 4.0))) ; negated claim
(check-sat)

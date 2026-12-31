; INV-013: median() of an even-length sorted integer list returns a value
; between its two middle elements: a <= Math.round((a + b) / 2) <= b.
; Code: src/stats-tokens.ts:22-29, median():
;   const sorted = [...values].sort((a, b) => a - b);
;   const mid = Math.floor(sorted.length / 2);
;   : Math.round((sorted[mid - 1] + sorted[mid]) / 2);   -> a = sorted[mid-1], b = sorted[mid], r
; Assumptions:
;   A1  a <= b            (the list is sorted; a and b are adjacent elements)
;   A2  a, b are integers (callers pass token counts: src/residency.ts:191, src/stats-tokens.ts:104)
; Math.round(x) is the integer r with r - 0.5 <= x < r + 0.5.
; Scope: all integers (LIA/LRA); doubles above 2^53 are outside the model.
; Mutation check: removing A1 flips unsat -> sat.
(declare-const a Int)
(declare-const b Int)
(declare-const r Int)
(assert (<= a b))                                               ; A1
(assert (<= (- (to_real r) 0.5) (/ (to_real (+ a b)) 2.0)))
(assert (< (/ (to_real (+ a b)) 2.0) (+ (to_real r) 0.5)))
(assert (or (< r a) (> r b)))                                   ; negated claim
(check-sat)

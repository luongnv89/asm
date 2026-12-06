; INV-009: bar(value, maxValue, maxWidth) produces non-negative repeat counts
; filled, empty with filled + empty = maxWidth WHEN 0 <= value <= maxValue,
; maxValue > 0, and integer maxWidth >= 0.
; Code: src/stats-index.ts:14-21, bar():
;   const filled = Math.round((value / maxValue) * maxWidth); -> filled
;   const empty = maxWidth - filled;                          -> empty
;   return ansi.green("#".repeat(filled)) + ansi.dim("-".repeat(empty));
; Assumptions (preconditions bar() relies on and does not enforce; CE-001..003
; demonstrate RangeError when violated):
;   A1  0 <= value <= maxValue
;   A2  maxValue > 0
;   A3  integer maxWidth >= 0
; Math.round(x) is the integer r with r - 0.5 <= x < r + 0.5.
; Mutation check: removing A1 upper bound (value <= maxValue) flips unsat -> sat.
(declare-const value Real)
(declare-const maxValue Real)
(declare-const x Real)
(declare-const maxWidth Int)
(declare-const filled Int)
(declare-const empty Int)
(assert (>= value 0.0))
(assert (<= value maxValue))                   ; A1 upper bound
(assert (> maxValue 0.0))                      ; A2
(assert (>= maxWidth 0))                       ; A3
(assert (= (* x maxValue) (* value (to_real maxWidth))))
(assert (<= (- (to_real filled) 0.5) x))
(assert (< x (+ (to_real filled) 0.5)))
(assert (= empty (- maxWidth filled)))
(assert (or (< filled 0) (> filled maxWidth) (< empty 0) (not (= (+ filled empty) maxWidth)))) ; negated claim
(check-sat)

; INV-006: clipText(text, max, marker) returns at most max UTF-16 units and
; slices inside the text, WHEN marker.length <= max.
; Code: src/utils/control-chars.ts, clipText():
;   if (text.length <= max) return text;                    -> branch not modelled (returns len <= max)
;   let end = Math.max(0, max - marker.length);             -> end0
;   if (end > 0 && last is a high surrogate) end--;         -> end is end0 or end0 - 1 (only when end0 > 0)
;   return text.slice(0, end) + marker;                     -> outLen = end + mk
; Symbols: len = text.length, mk = marker.length.
; Assumptions: len > max (the cut branch), max >= 0, mk >= 0, and P: mk <= max.
; The query asserts the assumptions and the NEGATION of
;   (0 <= end <= len) and (outLen <= max); unsat = proved.
(set-logic QF_LIA)
(declare-const len Int)
(declare-const max Int)
(declare-const mk Int)
(declare-const end0 Int)
(declare-const end Int)
(assert (> len max))
(assert (>= max 0))
(assert (>= mk 0))
(assert (<= mk max))                                  ; P
(assert (= end0 (ite (> (- max mk) 0) (- max mk) 0)))
(assert (or (= end end0) (and (> end0 0) (= end (- end0 1)))))
(assert (or (< end 0) (> end len) (> (+ end mk) max))) ; negated claim
(check-sat)

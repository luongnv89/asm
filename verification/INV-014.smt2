; INV-014: the skill list's scroll window stays inside the list and keeps the
; cursor visible: 0 <= start, start + max <= total, start <= selectedIndex < start + max.
; Code: src/views/skill-list.tsx:84-93, SkillListView():
;   const total = skills.length;
;   const max = Math.max(1, visibleCount);                        -> max >= 1
;   let start = 0;
;   if (total > max) {
;     start = Math.max(0, Math.min(total - max, selectedIndex - Math.floor(max / 2)));
;   }
; Assumptions:
;   A1  total > max >= 1                 (the branch that computes start)
;   A2  0 <= selectedIndex < total       (the caller keeps the cursor on a row; not checked here)
; Math.floor(max / 2) for a positive integer max is (div max 2).
; Scope: all integers (LIA). Mutation check: removing A2 flips unsat -> sat.
(declare-const total Int)
(declare-const max Int)
(declare-const sel Int)
(declare-const start Int)
(define-fun imin ((x Int) (y Int)) Int (ite (<= x y) x y))
(define-fun imax ((x Int) (y Int)) Int (ite (>= x y) x y))
(assert (>= max 1))
(assert (> total max))                                          ; A1
(assert (and (>= sel 0) (< sel total)))                         ; A2
(assert (= start (imax 0 (imin (- total max) (- sel (div max 2))))))
(assert (or (< start 0) (> (+ start max) total) (> start sel) (>= sel (+ start max)))) ; negated claim
(check-sat)

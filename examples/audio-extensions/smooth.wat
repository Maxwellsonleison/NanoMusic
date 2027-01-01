(module
  (memory (export "memory") 1 1)
  ;; Average adjacent frames independently on left and right.
  (func (export "nano") (param $op i32) (param $n i32) (param i32 i64 f32) (result i32)
    (local $i i32)
    (if (i32.eqz (local.get $op)) (then (return (i32.const 1))))
    (loop $next
      (f32.store offset=32768 (local.get $i)
        (f32.mul (f32.const 0.5) (f32.add (f32.load (local.get $i)) (f32.load offset=8 (local.get $i)))))
      (local.set $i (i32.add (local.get $i) (i32.const 4)))
      (br_if $next (i32.lt_u (local.get $i) (i32.mul (local.get $n) (i32.const 8)))))
    local.get $n))

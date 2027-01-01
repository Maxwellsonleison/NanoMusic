(module
  (memory (export "memory") 1 1)
  (func (export "nano") (param $op i32) (param $n i32) (param i32 i64 f32) (result i32)
    (if (i32.eqz (local.get $op)) (then (return (i32.const 1))))
    (memory.copy (i32.const 32768) (i32.const 0) (i32.mul (local.get $n) (i32.const 8)))
    local.get $n))

(module
  (memory (export "memory") 1 1)
  (func (export "run") (param $size i32) (param $rounds i32)
    (local $index i32)
    (loop $round
      (local.set $index (i32.const 0))
      (loop $element
        (v128.store (local.get $index)
          (i32x4.add
            (i32x4.mul (v128.load (local.get $index)) (i32x4.splat (i32.const 1664525)))
            (i32x4.splat (i32.const 1013904223))))
        (local.set $index (i32.add (local.get $index) (i32.const 16)))
        (br_if $element (i32.lt_u (local.get $index) (local.get $size))))
      (local.set $rounds (i32.sub (local.get $rounds) (i32.const 1)))
      (br_if $round (local.get $rounds)))))

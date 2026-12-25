(module
  (memory (export "memory") 1 1)
  (func (export "run") (param $size i32) (param $rounds i32)
    (local $index i32)
    (loop $round
      (local.set $index (i32.const 0))
      (loop $element
        (i32.store (local.get $index)
          (i32.add
            (i32.mul (i32.load (local.get $index)) (i32.const 1664525))
            (i32.const 1013904223)))
        (local.set $index (i32.add (local.get $index) (i32.const 4)))
        (br_if $element (i32.lt_u (local.get $index) (local.get $size))))
      (local.set $rounds (i32.sub (local.get $rounds) (i32.const 1)))
      (br_if $round (local.get $rounds)))))

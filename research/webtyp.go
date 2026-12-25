package main

import (
	"encoding/json"
	"syscall/js"

	"webtyp.com/device/frontend"
)

func main() {
	done := js.Global().Get("finishWebtyp")
	perf := js.Global().Get("performance")
	start := perf.Call("now").Float()
	profile, err := frontend.Detect()
	elapsed := perf.Call("now").Float() - start
	output := map[string]any{"detectMs": elapsed, "profile": profile}
	if err != nil {
		output["error"] = err.Error()
	}
	state := uint32(0)
	work := func() {
		for i := 0; i < 4096; i++ {
			state = state*1664525 + 1013904223
		}
	}
	rates := make([]float64, 3)
	for index := range rates {
		rates[index] = float64(frontend.Bench(work, 12))
	}
	output["ratesPerSecond"] = rates
	output["checksum"] = state
	payload, _ := json.Marshal(output)
	done.Invoke(string(payload))
}

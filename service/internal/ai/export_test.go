package ai

import "time"

// SetPingEvery shortens the watch stream's ping for a test.
func SetPingEvery(d time.Duration) (restore func()) {
	old := pingEvery
	pingEvery = d
	return func() { pingEvery = old }
}

// Wait returns once every run has ended and been recorded.
func (js *Jobs) Wait() { js.wg.Wait() }

// SetPushAfter replaces the push grace timer: after gets each pending push.
func (js *Jobs) SetPushAfter(after func(push func())) { js.after = after }

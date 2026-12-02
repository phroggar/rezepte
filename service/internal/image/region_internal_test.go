package image

import (
	stdimage "image"
	"testing"
)

func TestParseRegion(t *testing.T) {
	for in, want := range map[string]*Region{
		"0,0,1,1":            nil,
		"0,0.5,1,0.5":        {X: 0, Y: 0.5, W: 1, H: 0.5},
		"0.2,0.3,0.8,0.7005": {X: 0.2, Y: 0.3, W: 0.8, H: 0.7},
		"0,0,0.0995,1":       {X: 0, Y: 0, W: 0.1, H: 1},
		"0.9005,0,0.1,1":     {X: 0.9, Y: 0, W: 0.1, H: 1},
	} {
		got, err := ParseRegion(in)
		if err != nil {
			t.Errorf("%q: %v", in, err)
			continue
		}
		if (got == nil) != (want == nil) || (got != nil && (*got != *want && !near(*got, *want))) {
			t.Errorf("%q: %+v, want %+v", in, got, want)
		}
	}
	for _, in := range []string{"", "0,0,1", "a,0,1,1", "0,0,0.09,1", "0.5,0,0.6,1", "-0.1,0,0.5,0.5", "NaN,0,1,1"} {
		if _, err := ParseRegion(in); err == nil {
			t.Errorf("%q parsed", in)
		}
	}
}

func near(a, b Region) bool {
	d := func(x, y float64) bool { return x-y < 1e-9 && y-x < 1e-9 }
	return d(a.X, b.X) && d(a.Y, b.Y) && d(a.W, b.W) && d(a.H, b.H)
}

func TestRegionPixels(t *testing.T) {
	if got := (Region{X: 0, Y: 0.5, W: 1, H: 0.5}).pixels(200, 400); got != stdimage.Rect(0, 200, 200, 400) {
		t.Errorf("lower half %v", got)
	}
	if got := (Region{X: 0.999, Y: 0.999, W: 0.1, H: 0.1}).pixels(10, 10); got.Dx() < 1 || got.Dy() < 1 || got.Max.X > 10 {
		t.Errorf("corner %v", got)
	}
}

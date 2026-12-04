package image

import (
	"bytes"
	stdimage "image"
	"image/color"
	"image/jpeg"
	"image/png"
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

// A region of a large PNG reaches the model no larger than a whole page the
// browser sends, and its transparent part white, not black.
func TestCropRegionCapsAndFlattens(t *testing.T) {
	src := stdimage.NewNRGBA(stdimage.Rect(0, 0, 4000, 3000)) // transparent
	var in bytes.Buffer
	if err := png.Encode(&in, src); err != nil {
		t.Fatal(err)
	}
	svc := NewService(nil, t.TempDir())
	out, err := svc.CropRegion(t.Context(), in.Bytes(), Region{X: 0, Y: 0, W: 1, H: 0.5})
	if err != nil {
		t.Fatal(err)
	}
	img, err := jpeg.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatal(err)
	}
	if b := img.Bounds(); b.Dx() != 1600 || b.Dy() != 600 {
		t.Errorf("crop %v, want 1600×600", b)
	}
	if r, _, _, _ := img.At(10, 10).RGBA(); r>>8 < 250 {
		t.Errorf("transparent part reads %v, want white", color.GrayModel.Convert(img.At(10, 10)))
	}
}

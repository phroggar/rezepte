package image

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	stdimage "image"
	"image/jpeg"
	"math"
	"strconv"
	"strings"
)

// MinRegion is a region's least width and height, as a fraction of the
// page: below it a frame holds a word or two, not a part of a recipe.
const MinRegion = 0.1

const regionQuality = 85

// ErrBadRegion is a region that is no "x,y,w,h" of fractions inside the
// page, or one narrower or lower than MinRegion.
var ErrBadRegion = errors.New("region must be x,y,w,h fractions inside the page, each side at least 0.1")

// Region is the part of a scanned page a member framed, as fractions of
// the upright page: X and Y place its top-left corner, W and H are its
// width and height.
type Region struct {
	X float64 `json:"x" minimum:"0" maximum:"1"`
	Y float64 `json:"y" minimum:"0" maximum:"1"`
	W float64 `json:"w" minimum:"0.1" maximum:"1"`
	H float64 `json:"h" minimum:"0.1" maximum:"1"`
}

// ParseRegion reads "x,y,w,h". The whole page, "0,0,1,1", is a nil
// region: a form cannot carry an empty value. A region reaching past an
// edge or short of MinRegion by at most 0.001 - the browser's rounding -
// is pulled back inside and grown to MinRegion.
func ParseRegion(s string) (*Region, error) {
	parts := strings.Split(s, ",")
	if len(parts) != 4 {
		return nil, ErrBadRegion
	}
	var v [4]float64
	for i, p := range parts {
		f, err := strconv.ParseFloat(strings.TrimSpace(p), 64)
		if err != nil || math.IsNaN(f) || f < 0 || f > 1 {
			return nil, ErrBadRegion
		}
		v[i] = f
	}
	r := Region{X: v[0], Y: v[1], W: v[2], H: v[3]}
	const slack = 0.001
	if r.W < MinRegion-slack || r.H < MinRegion-slack || r.X+r.W > 1+slack || r.Y+r.H > 1+slack {
		return nil, ErrBadRegion
	}
	r.W, r.H = max(min(r.W, 1-r.X), MinRegion), max(min(r.H, 1-r.Y), MinRegion)
	r.X, r.Y = min(r.X, 1-r.W), min(r.Y, 1-r.H)
	if r.X <= slack && r.Y <= slack && r.W >= 1-slack && r.H >= 1-slack {
		return nil, nil
	}
	return &r, nil
}

// pixels turns r into pixels of a w×h image, at least one pixel each way.
func (r Region) pixels(w, h int) stdimage.Rectangle {
	x0 := min(int(math.Round(r.X*float64(w))), w-1)
	y0 := min(int(math.Round(r.Y*float64(h))), h-1)
	x1 := max(x0+1, min(int(math.Round((r.X+r.W)*float64(w))), w))
	y1 := max(y0+1, min(int(math.Round((r.Y+r.H)*float64(h))), h))
	return stdimage.Rect(x0, y0, x1, y1)
}

// CropRegion decodes a page the way a recipe photo is decoded - the same
// formats, limits, EXIF orientation and decode slots - and returns the part
// inside r as a JPEG, at most as large as the browser makes a whole page
// (the detail variant's long edge), transparency on white.
func (s *Service) CropRegion(ctx context.Context, data []byte, r Region) ([]byte, error) {
	select {
	case s.decodeSlots <- struct{}{}:
	case <-ctx.Done():
		return nil, fmt.Errorf("wait for decode slot: %w", ctx.Err())
	}
	defer func() { <-s.decodeSlots }()

	img, err := decode(data)
	if err != nil {
		return nil, err
	}
	b := img.Bounds()
	var out bytes.Buffer
	part := subImage(img, r.pixels(b.Dx(), b.Dy()).Add(b.Min))
	w, h := fit(part.Bounds().Dx(), part.Bounds().Dy(), variants[1].maxSide)
	part = resize(part, w, h)
	if err := jpeg.Encode(&out, part, &jpeg.Options{Quality: regionQuality}); err != nil {
		return nil, fmt.Errorf("encode region: %w", err)
	}
	return out.Bytes(), nil
}

package ai_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	stdimage "image"
	"image/color"
	"image/jpeg"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/db/dbtest"
	"github.com/s-frei/rezepte/service/internal/image"
	"github.com/s-frei/rezepte/service/internal/problem"
)

// twoHalves is a 200×400 JPEG page, white above and black below.
func twoHalves(t *testing.T) []byte {
	t.Helper()
	img := stdimage.NewGray(stdimage.Rect(0, 0, 200, 400))
	for y := 200; y < 400; y++ {
		for x := range 200 {
			img.SetGray(x, y, color.Gray{})
		}
	}
	for y := range 200 {
		for x := range 200 {
			img.SetGray(x, y, color.Gray{Y: 255})
		}
	}
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// The model reads only the framed lower half and every other page as it
// came, in order; the job keeps the whole page for the recipe, and lists
// the region for a resume.
func TestScanPhotoModeSendsTheRegion(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindImage)
	release := make(chan struct{})
	defer close(release)
	e.answer = blockingAnswer(release, "")
	page := twoHalves(t)
	id := e.started(t, e.ann, "photo", "", []string{"0,0.5,1,0.5", "0,0,1,1"}, page, pngPage)

	seen := <-e.seen
	if len(seen.user) != 2 {
		t.Fatalf("user parts %+v, want two images and no text", seen.user)
	}
	url := seen.user[0].ImageURL.URL
	prefix := "data:image/jpeg;base64,"
	if !strings.HasPrefix(url, prefix) {
		t.Fatalf("first part %.40q, want a JPEG", url)
	}
	crop, err := base64.StdEncoding.DecodeString(url[len(prefix):])
	if err != nil {
		t.Fatal(err)
	}
	img, err := jpeg.Decode(bytes.NewReader(crop))
	if err != nil {
		t.Fatal(err)
	}
	if b := img.Bounds(); b.Dx() != 200 || b.Dy() != 200 {
		t.Errorf("crop is %v, want 200×200", b)
	}
	if r, _, _, _ := img.At(100, 100).RGBA(); r > 0x2000 {
		t.Errorf("crop's middle is %#x, want the black lower half", r)
	}
	if want := "data:image/png;base64," + base64.StdEncoding.EncodeToString(pngPage); seen.user[1].ImageURL.URL != want {
		t.Errorf("an unframed page is sent as it came")
	}

	photo := e.do(t, http.MethodGet, scansPath+"/"+id+"/photos/0", nil, "", e.ann, "")
	kept, _ := io.ReadAll(photo.Body)
	if !bytes.Equal(kept, page) {
		t.Errorf("the job keeps %d bytes, want the whole page of %d", len(kept), len(page))
	}

	list := e.do(t, http.MethodGet, scansPath, nil, "", e.ann, "")
	var jobs []struct {
		Regions []*struct{ X, Y, W, H float64 }
	}
	_ = json.NewDecoder(list.Body).Decode(&jobs)
	if len(jobs) != 1 || len(jobs[0].Regions) != 2 || jobs[0].Regions[1] != nil ||
		jobs[0].Regions[0] == nil || *jobs[0].Regions[0] != (struct{ X, Y, W, H float64 }{0, 0.5, 1, 0.5}) {
		t.Errorf("listed regions %+v", jobs)
	}
}

func TestScanRegionRefusals(t *testing.T) {
	e := newScanEnv(t)
	e.useModels(t, ai.KindImage)
	page := twoHalves(t)
	for name, tc := range map[string]struct {
		regions []string
		photos  [][]byte
		reason  string
	}{
		"fewer regions than photos": {[]string{"0,0,1,1"}, [][]byte{page, page}, "invalid body.region"},
		"empty":                     {[]string{"0,0,1,1", ""}, [][]byte{page, page}, "invalid body.region"},
		"unreadable (image.ParseRegion has every way)": {[]string{"0.5,0,0.6,1"}, [][]byte{page}, "invalid body.region"},
		"a page it cannot read":                        {[]string{"0,0,1,0.5"}, [][]byte{jpegPage}, "unreadable_file body.photo"},
	} {
		t.Run(name, func(t *testing.T) {
			wantReason(t, e.start(t, e.ann, "photo", "", tc.regions, tc.photos...), 422, tc.reason)
		})
	}
}

// readPage refuses at the locations its caller names: the refine's photos
// sit in a JSON array, the scan's in a form.
func TestReadPage(t *testing.T) {
	images := image.NewService(dbtest.Open(t), t.TempDir())
	big := append(append([]byte{}, pngPage...), make([]byte, 5<<20)...)
	for name, tc := range map[string]struct {
		data   []byte
		region string
		status int
		want   string
	}{
		"too large":     {big, "", 413, "file_too_large body.photos"},
		"not an image":  {[]byte("GIF89a not allowed"), "", 422, "unsupported_type body.photos"},
		"bad region":    {pngPage, "0.5,0,0.6,1", 422, "invalid body.photos[1].region"},
		"cannot decode": {jpegPage, "0,0,1,0.5", 422, "unreadable_file body.photos"},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := ai.ReadPage(context.Background(), images, tc.data, tc.region, ai.ModePhoto, "body.photos", "body.photos[1].region")
			m, ok := errors.AsType[*problem.ErrorModel](err)
			if !ok || m.Status != tc.status || len(m.Errors) != 1 || string(m.Errors[0].Code)+" "+m.Errors[0].Location != tc.want {
				t.Fatalf("err %#v, want %d %s", err, tc.status, tc.want)
			}
		})
	}
	p, err := ai.ReadPage(context.Background(), images, twoHalves(t), "0,0.5,1,0.5", ai.ModeText, "body.photos", "body.photos[0].region")
	if err != nil || p.Crop != nil || p.Region == nil || p.MIME != "image/jpeg" {
		t.Fatalf("text mode page %+v, %v: want the region and no crop", p.Region, err)
	}
}

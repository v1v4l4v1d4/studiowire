package studio

import (
	"bytes"
	"image"
	"image/png"
	"testing"
)

func TestThumbnailPreservesTransparencyAndSkipsSmallOrInvalidImages(t *testing.T) {
	encode := func(width int) []byte {
		t.Helper()
		im := image.NewNRGBA(image.Rect(0, 0, width, 12))
		for i := range im.Pix {
			im.Pix[i] = byte(i % 239)
		}
		var b bytes.Buffer
		if err := png.Encode(&b, im); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	for _, data := range [][]byte{nil, []byte("bad"), encode(12), encode(1024)[:40]} {
		if b := thumbnail(data); b != nil {
			t.Fatal("expected original fallback")
		}
	}
	thumb := thumbnail(encode(1024))
	im, err := png.Decode(bytes.NewReader(thumb))
	if err != nil || im.Bounds().Dx() != 512 || im.Bounds().Dy() != 6 {
		t.Fatal("invalid PNG preview", err)
	}
	if _, _, _, a := im.At(0, 0).RGBA(); a == 65535 {
		t.Fatal("lost transparency")
	}
}

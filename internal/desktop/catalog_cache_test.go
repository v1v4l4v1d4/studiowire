package desktop

import (
	"sync"
	"testing"
	"time"

	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

func TestLocalSessionsCache(t *testing.T) {
	home := t.TempDir()
	l := New(home, home, "")
	first := l.Sessions()
	var group sync.WaitGroup
	for range 16 {
		group.Go(func() {
			c := l.Sessions()
			if &c.Agents[0] != &first.Agents[0] {
				t.Error("parallel polls rescanned")
			}
		})
	}
	group.Wait()
	for _, invalidate := range []func(){
		func() { l.validUntil = time.Now().Add(-time.Second) },
		func() { _, _ = l.CreateSession("invalid", "", "") },
		func() { l.Deliver("invalid", "", studio.User, "test") },
		func() { l.DeliverInitial("invalid", "", "test") },
	} {
		invalidate()
		next := l.Sessions()
		if &next.Agents[0] == &first.Agents[0] {
			t.Fatal("stale snapshot")
		}
		first = next
	}
}

package desktop

import (
	"encoding/json"
	"time"
)

// Resume on the desktop's existing connection only. Codex drains its own
// queue in order. In particular, never force a queue start or replay input.
func (b *codexBridge) wakeQueued(thread, queuedID string) string {
	if !valid(thread) || !valid(queuedID) {
		return "failed"
	}
	b.mu.Lock()
	if b.active[thread] != "" || b.waking[thread] || b.fresh[thread] {
		b.mu.Unlock()
		return "skipped"
	}
	b.waking[thread] = true
	b.mu.Unlock()
	defer func() {
		b.mu.Lock()
		delete(b.waking, thread)
		b.mu.Unlock()
	}()

	read, ok := b.call("thread/read", map[string]any{"threadId": thread, "includeTurns": false}, 2*time.Second)
	th := read.Result.Thread
	if !ok || read.Error != nil || th.ID != thread {
		return "unknown"
	}
	if th.Status.Type != "notLoaded" || th.Ephemeral || (th.CanAcceptDirectInput != nil && !*th.CanAcceptDirectInput) {
		return "skipped"
	}

	// A cold thread can be paused by a prior interrupt. Inspect only the
	// newest turn header, without fetching the history of long conversations.
	last, ok := b.call("thread/turns/list", map[string]any{
		"threadId": thread, "sortDirection": "desc", "limit": 1, "itemsView": "notLoaded",
	}, 3*time.Second)
	var turns []struct{ Status string }
	if !ok || last.Error != nil || json.Unmarshal(last.Result.Data, &turns) != nil || turns == nil {
		return "unknown"
	}
	if len(turns) > 0 && turns[0].Status != "completed" && turns[0].Status != "failed" {
		return "skipped"
	}

	// The desktop or the user may already have consumed or removed this item.
	present, ok := b.queuedItemPresent(thread, queuedID)
	if !ok {
		return "unknown"
	}
	b.mu.Lock()
	busy := b.active[thread] != ""
	b.mu.Unlock()
	if !present || busy {
		return "skipped"
	}
	resumed, ok := b.call("thread/resume", map[string]any{"threadId": thread, "excludeTurns": true}, 12*time.Second)
	if !ok || resumed.Error != nil || resumed.Result.Thread.ID != thread {
		return "unknown"
	}
	return "resumed"
}

func (b *codexBridge) queuedItemPresent(thread, queuedID string) (present, ok bool) {
	params := map[string]any{"threadId": thread, "limit": 100}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		queue, ok := b.call("thread/queue/list", params, time.Until(deadline))
		var items []struct{ ID string }
		if !ok || queue.Error != nil || json.Unmarshal(queue.Result.Data, &items) != nil {
			return false, false
		}
		for _, item := range items {
			if item.ID == queuedID {
				return true, true
			}
		}
		if queue.Result.NextCursor == "" {
			return false, true
		}
		if params["cursor"] == queue.Result.NextCursor {
			break
		}
		params["cursor"] = queue.Result.NextCursor
	}
	return false, false
}

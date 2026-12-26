package desktop

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

type rolloutStateEntry struct {
	size      int64
	mtimeNano int64
	state     string
	detail    string
}

var rolloutCache = struct {
	sync.Mutex
	entries map[string]rolloutStateEntry
}{entries: map[string]rolloutStateEntry{}}

const (
	rolloutStaleAfter = 20 * time.Minute
	rolloutChunkSize  = 64 << 10
	rolloutMaxTail    = 16 << 20
)

var (
	rolloutEventMsgMarker    = []byte(`"event_msg"`)
	rolloutTaskPrefixMarker  = []byte(`"task_`)
	rolloutTurnAbortedMarker = []byte(`"turn_aborted"`)
	rolloutErrorMarker       = []byte(`"error"`)
	rolloutActivityMarkers   = [][]byte{
		[]byte(`"response_item"`),
		[]byte(`"token_usage_record"`),
		[]byte(`"world_state"`),
		[]byte(`"turn_context"`),
		[]byte(`"item_completed"`),
		[]byte(`"token_count"`),
		[]byte(`"compacted"`),
	}
)

// codexRolloutState inspects the tail of a Codex rollout JSONL file. The cache
// is keyed by size and mtime so unchanged files only cost one stat call.
func codexRolloutState(rolloutPath string) (string, string) {
	path := filepath.Clean(strings.TrimSpace(rolloutPath))
	if path == "" || path == "." {
		return studio.StateIdle, ""
	}
	fi, err := os.Stat(path)
	if err != nil || !fi.Mode().IsRegular() {
		return studio.StateIdle, ""
	}
	size, mtime := fi.Size(), fi.ModTime().UnixNano()
	rolloutCache.Lock()
	entry, ok := rolloutCache.entries[path]
	rolloutCache.Unlock()
	if ok && entry.size == size && entry.mtimeNano == mtime {
		if entry.state == studio.StateWorking && time.Since(fi.ModTime()) >= rolloutStaleAfter {
			return studio.StateIdle, ""
		}
		return entry.state, entry.detail
	}
	state, detail := scanRollout(path, fi)
	rolloutCache.Lock()
	rolloutCache.entries[path] = rolloutStateEntry{size: size, mtimeNano: mtime, state: state, detail: detail}
	rolloutCache.Unlock()
	return state, detail
}

func scanRollout(path string, fi os.FileInfo) (string, string) {
	f, err := os.Open(path)
	if err != nil {
		return studio.StateIdle, ""
	}
	defer f.Close()
	end := fi.Size()
	start := end - rolloutMaxTail
	if start < 0 {
		start = 0
	}
	pos := end
	var pending []byte
	sawActivity := false
	for pos > start {
		n := int64(rolloutChunkSize)
		if pos-n < start {
			n = pos - start
		}
		pos -= n
		chunk := make([]byte, n)
		if _, err := f.ReadAt(chunk, pos); err != nil && !errors.Is(err, io.EOF) {
			return studio.StateIdle, ""
		}
		data := append(chunk, pending...)
		begin := 0
		if pos > start {
			if i := bytes.IndexByte(data, '\n'); i >= 0 {
				pending = append([]byte(nil), data[:i]...)
				begin = i + 1
			} else {
				pending = data
				continue
			}
		} else {
			pending = nil
		}
		lines := bytes.Split(data[begin:], []byte{'\n'})
		for i := len(lines) - 1; i >= 0; i-- {
			line := bytes.TrimSpace(lines[i])
			if len(line) == 0 {
				continue
			}
			if !sawActivity && hasRolloutTurnActivity(line) {
				sawActivity = true
			}
			state, detail, found := rolloutLineState(line, fi.ModTime())
			if found {
				return state, detail
			}
		}
	}
	// If an active turn wrote more than rolloutMaxTail bytes of tool calls,
	// reasoning, and world_state snapshots since task_started without emitting
	// task_complete/turn_aborted/error, keep reporting working while fresh.
	if start > 0 && sawActivity && time.Since(fi.ModTime()) < rolloutStaleAfter {
		return studio.StateWorking, ""
	}
	return studio.StateIdle, ""
}

func hasRolloutTurnActivity(line []byte) bool {
	for _, m := range rolloutActivityMarkers {
		if bytes.Contains(line, m) {
			return true
		}
	}
	return false
}

func hasRolloutLifecycleCandidate(line []byte) bool {
	if !bytes.Contains(line, rolloutEventMsgMarker) {
		return false
	}
	return bytes.Contains(line, rolloutTaskPrefixMarker) ||
		bytes.Contains(line, rolloutTurnAbortedMarker) ||
		bytes.Contains(line, rolloutErrorMarker)
}

func rolloutLineState(line []byte, modified time.Time) (string, string, bool) {
	line = bytes.TrimSpace(line)
	if len(line) == 0 || !hasRolloutLifecycleCandidate(line) {
		return "", "", false
	}
	var event struct {
		Type    string `json:"type"`
		Payload struct {
			Type string `json:"type"`
		} `json:"payload"`
	}
	if json.Unmarshal(line, &event) != nil || event.Type != "event_msg" {
		return "", "", false
	}
	switch event.Payload.Type {
	case "task_started":
		if time.Since(modified) < rolloutStaleAfter {
			return studio.StateWorking, "", true
		}
		return studio.StateIdle, "", true
	case "task_complete", "turn_aborted":
		return studio.StateIdle, "", true
	case "error", "task_failed":
		return studio.StateError, "最近回合执行失败", true
	default:
		return "", "", false
	}
}

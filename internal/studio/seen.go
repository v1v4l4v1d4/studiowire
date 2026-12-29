package studio

import (
	"database/sql"
	"errors"
)

// Add the cursor and seed old histories atomically. Opening the DB again must
// never acknowledge messages that arrived since the first migration.
func migrateSeen(db *sql.DB) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var exists bool
	if err = tx.QueryRow(`SELECT EXISTS (SELECT 1 FROM pragma_table_info('rooms') WHERE name='last_seen_id')`).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		if _, err = tx.Exec(`ALTER TABLE rooms ADD COLUMN last_seen_id INTEGER NOT NULL DEFAULT 0;
 UPDATE rooms SET last_seen_id=COALESCE(
   (SELECT MAX(m.id) FROM messages m WHERE m.room=rooms.id AND m.sender<>'user'),0)`); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// Read receipts do not change the timeline revision. A stale client can neither
// rewind the cursor nor acknowledge a future message by submitting a large ID.
func advanceSeen(tx *sql.Tx, room string, target int64) (int64, error) {
	var seen, incoming int64
	err := tx.QueryRow(`SELECT last_seen_id,
 COALESCE((SELECT MAX(id) FROM messages WHERE room=rooms.id AND sender<>'user'),0)
 FROM rooms WHERE id=? AND archived=0`, room).Scan(&seen, &incoming)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrMissing
	}
	if err != nil {
		return 0, err
	}
	if target <= 0 || target > incoming {
		target = incoming
	}
	if target <= seen {
		return seen, nil
	}
	_, err = tx.Exec("UPDATE rooms SET last_seen_id=? WHERE id=? AND last_seen_id<?", target, room, target)
	return target, err
}

func (s *Service) MarkSeen(room string, target int64) (int64, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	seen, err := advanceSeen(tx, room, target)
	if err != nil {
		return 0, err
	}
	return seen, tx.Commit()
}

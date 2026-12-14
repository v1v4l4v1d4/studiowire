package studio

import (
	"database/sql"
	"errors"
	"time"
)

const (
	day         = 24 * time.Hour
	RememberFor = 365 * day
)

// Only a keyed digest of each browser credential is ever stored.
func (s *Service) NewWebSession(digest []byte, remember bool, now time.Time) error {
	ttl := day
	if remember {
		ttl = RememberFor
	}
	if _, err := s.db.Exec("DELETE FROM web_sessions WHERE expires<=?", now.Unix()); err != nil {
		return err
	}
	_, err := s.db.Exec("INSERT INTO web_sessions(digest,expires,remembered) VALUES(?,?,?)", digest, now.Add(ttl).Unix(), remember)
	return err
}

type WebSession struct {
	Valid, Remembered, Renewed bool
}

func (s *Service) WebSession(digest []byte, now time.Time) (WebSession, error) {
	var session WebSession
	var expires int64
	err := s.db.QueryRow("SELECT expires,remembered FROM web_sessions WHERE digest=? AND expires>?", digest, now.Unix()).Scan(&expires, &session.Remembered)
	if errors.Is(err, sql.ErrNoRows) {
		return WebSession{}, nil
	}
	if err != nil {
		return WebSession{}, err
	}
	// Room polling is frequent. Renew at most daily, never recreate a revoked session.
	if session.Remembered && expires <= now.Add(RememberFor-day).Unix() {
		result, err := s.db.Exec("UPDATE web_sessions SET expires=? WHERE digest=? AND expires>?", now.Add(RememberFor).Unix(), digest, now.Unix())
		if err != nil {
			return WebSession{}, err
		}
		if n, err := result.RowsAffected(); err != nil || n == 0 {
			return WebSession{}, err
		}
		session.Renewed = true
	}
	session.Valid = true
	return session, nil
}

func (s *Service) RevokeWebSession(digest []byte) error {
	_, err := s.db.Exec("DELETE FROM web_sessions WHERE digest=?", digest)
	return err
}

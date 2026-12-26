package studio

// roomDeliveryStatus applies the live delivery state owned by this node on top
// of the desktop client's own session runtime state. Transient states are only
// computed while reading active rooms and are never persisted.
func (s *Service) roomDeliveryStatus(roomID, provider, state, detail string) (string, string) {
	var sending int
	if err := s.db.QueryRow(`SELECT EXISTS(
 SELECT 1 FROM deliveries d JOIN messages m ON m.id=d.message_id
 WHERE m.room=? AND d.recipient=? AND d.status='sending')`, roomID, provider).Scan(&sending); err == nil && sending != 0 {
		return StateWorking, ""
	}
	if state != StateIdle {
		return state, detail
	}
	var messageID int64
	var status, deliveryDetail string
	err := s.db.QueryRow(`SELECT m.id,d.status,COALESCE(d.detail,'')
 FROM deliveries d JOIN messages m ON m.id=d.message_id
 WHERE m.room=? AND d.recipient=? ORDER BY m.id DESC LIMIT 1`, roomID, provider).Scan(&messageID, &status, &deliveryDetail)
	if err != nil || status != "failed" {
		return state, detail
	}
	var latestIncoming int64
	if err := s.db.QueryRow(`SELECT COALESCE(MAX(id),0) FROM messages WHERE room=? AND sender=?`, roomID, provider).Scan(&latestIncoming); err != nil {
		return state, detail
	}
	if messageID <= latestIncoming {
		return state, detail
	}
	if deliveryDetail == "" {
		deliveryDetail = "最近一次投递失败"
	}
	return StateError, deliveryDetail
}

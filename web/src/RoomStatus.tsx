import { t } from './i18n'
import { agents, label, type Room } from './shared'

type StatusKind = 'question' | 'delivery' | 'working' | 'error' | 'unread'
type Status = { kind: StatusKind; title: string }

export function working(room: Room) {
  return !room.archived && agents.some((a) => room.members[a]?.state === 'working')
}

export function roomStatus(room: Room, localSeen = 0): Status | undefined {
  if (room.archived) return
  if (room.prompts?.length) return { kind: 'question', title: t('room_question') }
  const failed = agents.find((a) => room.members[a]?.delivery_error)
  if (failed) {
    const member = room.members[failed]!
    return {
      kind: 'delivery',
      title: [label[failed], t('room_delivery'), member.delivery_detail || member.state_detail]
        .filter(Boolean)
        .join(' · '),
    }
  }
  if (working(room)) return { kind: 'working', title: t('room_working') }
  const error = agents.find((a) => room.members[a]?.state === 'error')
  if (error) {
    return {
      kind: 'error',
      title: label[error] + ' · ' + (room.members[error]?.state_detail || t('status_error')),
    }
  }
  if ((room.last_incoming_id || 0) > Math.max(localSeen, room.last_seen_id || 0))
    return { kind: 'unread', title: t('has_unread') }
}

export function RoomBadge({ status }: { status?: Status }) {
  if (!status) return null
  const { kind, title } = status
  const classes = [
    'roomBadge',
    kind === 'question' && 'needsAnswer',
    kind === 'unread' && 'unreadDot',
  ]
  return (
    <span
      className={classes.filter(Boolean).join(' ')}
      data-status={kind}
      role="img"
      aria-label={title}
      title={title}
    >
      <span className="roomBadgeShape" aria-hidden="true">
        {kind === 'question' ? '?' : kind === 'delivery' || kind === 'error' ? '!' : null}
      </span>
    </span>
  )
}

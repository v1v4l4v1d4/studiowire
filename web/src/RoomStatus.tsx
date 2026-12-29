import { t } from './i18n'
import { agents, label, type Room } from './shared'

const priority = ['question', 'delivery', 'working', 'error', 'unread'] as const
type Status = { kind: (typeof priority)[number]; title: string }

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

export function highestStatus(statuses: (Status | undefined)[]) {
  return statuses.reduce<Status | undefined>(
    (best, status) =>
      status && (!best || priority.indexOf(status.kind) < priority.indexOf(best.kind))
        ? status
        : best,
    undefined,
  )
}

export function RoomBadge({ status, corner }: { status?: Status; corner?: boolean }) {
  if (!status) return null
  const { kind, title } = status
  const classes = [
    'roomBadge',
    corner && 'sidebarReminderDot',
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
      {kind === 'question' ? '?' : kind === 'delivery' || kind === 'error' ? '!' : null}
    </span>
  )
}

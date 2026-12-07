import time

from .member_invitations import write_transaction


def notify(db, memberIds, message, targetType=None, targetId=None, eventKey=None):
    """在调用方事务内发送通知；事件键防止同一成员收到重复提醒。"""
    for memberId in dict.fromkeys(memberIds):
        dedupeKey = f"{memberId}:{eventKey}" if eventKey else None
        if dedupeKey and db.execute(
            "SELECT 1 FROM notification_context WHERE dedupe_key = ?", (dedupeKey,)
        ).fetchone():
            continue
        notificationId = db.execute(
            "INSERT INTO notifications(member_id, message) VALUES (?, ?)", (memberId, message)
        ).lastrowid
        from .wechat_notifications import enqueue_notification
        enqueue_notification(db,notificationId)
        if targetType:
            db.execute(
                """INSERT INTO notification_context(id, target_type, target_id, dedupe_key)
                   VALUES (?, ?, ?, ?)""", (notificationId, targetType, targetId, dedupeKey),
            )


def refresh_task_reminders(db, actor, web):
    """查询通知时补发本人执行或创建任务的提醒，无需常驻调度服务。"""
    now = int(time.time())
    with write_transaction(db):
        rows = db.execute(
            """SELECT id, title, deadline FROM tasks WHERE status != 'done' AND deadline <= ?
               AND (assignee_id = ? OR (? = 1 AND creator_id = ?))""",
            (now + 86400, actor["id"], web, actor["id"]),
        ).fetchall()
        for row in rows:
            overdue = row["deadline"] < now
            stage = "overdue" if overdue else "due_soon"
            message = f"任务「{row['title']}」" + ("已逾期，请及时处理" if overdue else "将在 24 小时内截止")
            notify(db, [actor["id"]], message, "tasks", row["id"],
                   f"task:{row['id']}:{row['deadline']}:{stage}")


def refresh_activity_reminders(db):
    """活动开始前24小时生成站内提醒；按成员、活动及开始时间去重。"""
    from datetime import datetime, timedelta, timezone
    now = int(time.time())
    with write_transaction(db):
        activities = db.execute("""SELECT id,title,start_at,location,department_id,organizer_id FROM activities
            WHERE status='approved' AND deleted_at IS NULL AND start_at>? AND start_at<=?""", (now, now + 86400)).fetchall()
        for activity in activities:
            members = db.execute("""SELECT id FROM members WHERE active=1 AND
                (role='president' OR (id=? AND role='department_admin') OR ? IS NULL OR department_id=?)""",
                (activity['organizer_id'], activity['department_id'], activity['department_id'])).fetchall()
            date = datetime.fromtimestamp(activity['start_at'], timezone(timedelta(hours=8))).strftime('%m月%d日 %H:%M')
            notify(db, [member['id'] for member in members],
                   f"活动「{activity['title']}」将于24小时内开始：{date}（北京时间），地点：{activity['location']}",
                   'activities', activity['id'], f"activity:{activity['id']}:{activity['start_at']}:day_before")


def refresh_due_tasks(db):
    """后台为任务执行人及创建人生成截止提醒，不依赖其打开通知页。"""
    now=int(time.time())
    with write_transaction(db):
        for task in db.execute("SELECT * FROM tasks WHERE status!='done' AND deadline<=?",(now+86400,)).fetchall():
            overdue=task['deadline']<now
            stage='overdue' if overdue else 'due_soon'
            recipients=[row[0] for row in db.execute('SELECT id FROM members WHERE active=1 AND id IN (?,?)',(task['assignee_id'],task['creator_id']))]
            notify(db,recipients,f"任务「{task['title']}」"+('已逾期，请及时处理' if overdue else '将在24小时内截止'),'tasks',task['id'],f"task:{task['id']}:{task['deadline']}:{stage}")

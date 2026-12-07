"""补充可重复执行的演示数据，保留现有账号与真实业务数据。"""
import argparse
import time
from contextlib import closing

from .database import connect, initialize_database
from .routes.membership import MemberInput, insert_member
from .routes.work import ActivityInput, insert_activity
from .services.member_invitations import write_transaction


def seed_demo(db):
    actor = db.execute("SELECT id, role FROM members WHERE role = 'president' AND active = 1 LIMIT 1").fetchone()
    if not actor:
        raise ValueError('请先初始化社长账号，再生成演示数据')
    counts = {'departments': 0, 'members': 0, 'activities': 0, 'tasks': 0}
    now = int(time.time())
    with write_transaction(db):
        for group, duties in [('宣传部', ['海报设计', '摄影记录', '推文编辑']), ('策划部', ['流程策划', '现场主持', '应急联络']), ('技术部', ['设备调试', '签到支持', '资料归档'])]:
            name = '演示·' + group
            cursor = db.execute('INSERT OR IGNORE INTO departments(name) VALUES (?)', (name,))
            counts['departments'] += cursor.rowcount
            department = db.execute('SELECT id, archived FROM departments WHERE name = ?', (name,)).fetchone()
            if department['archived']:
                continue
            departmentId = department['id']
            memberIds = []
            for index, duty in enumerate(duties):
                rosterId = f'DEMO-{departmentId}-{index + 1}'
                prior = db.execute('SELECT id FROM roster_details WHERE roster_id = ?', (rosterId,)).fetchone()
                if prior:
                    memberIds.append(prior['id'])
                    continue
                memberIds.append(insert_member(db, MemberInput(displayName=f'演示{group[0]}同学{index + 1}',
                    departmentId=departmentId, rosterId=rosterId, college='示例学院', major='示例专业', duty=duty)))
                counts['members'] += 1
            title = '演示·' + {'宣传部': '社团成果展', '策划部': '迎新交流会', '技术部': '技术体验日'}[group]
            prior = db.execute('SELECT id FROM activities WHERE title = ?', (title,)).fetchone()
            if prior:
                continue
            activityId = insert_activity(db, actor, ActivityInput(title=title, location='学生活动中心',
                startAt=now + 3 * 86400, endAt=now + 3 * 86400 + 7200, expectedAttendees=50,
                departmentId=departmentId, emergencyPlan='遇到突发情况立即停止活动，联络值班老师并按现场引导疏散。'))
            db.execute("UPDATE activities SET status = 'approved' WHERE id = ?", (activityId,))
            counts['activities'] += 1
            for index, memberId in enumerate(memberIds):
                db.execute('''INSERT INTO tasks(creator_id, assignee_id, department_id, activity_id,
                              title, requirements, deadline, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)''',
                           (actor['id'], memberId, departmentId, activityId, duties[index], '提交说明及相关文件供负责人验收',
                            now + (index + 1) * 86400, ['pending', 'doing', 'done'][index]))
                counts['tasks'] += 1
    return counts


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='生成 3 个演示部门、9 名成员、3 场活动和 9 项活动分工，不开通演示账号')
    parser.parse_args()
    initialize_database()
    with closing(connect()) as db:
        print('演示数据已准备：', seed_demo(db))

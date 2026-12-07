"""通知批量已读与策划案删除使用临时数据验证身份、确认和新增消息边界。"""
import unittest
from contextlib import closing
from backend.database import connect
from tests import test_regressions as base
from tests import test_activity_plans as plans


class NotificationPlanTests(unittest.TestCase):
    setUp = base.RegressionTests.setUp
    client = base.RegressionTests.client
    member = base.RegressionTests.member
    member_client = base.RegressionTests.member_client
    ok = base.RegressionTests.ok
    activity = plans.ActivityPlanTests.activity
    upload = plans.ActivityPlanTests.upload

    def test_read_batch_is_owned_idempotent_and_keeps_new_messages(self):
        with closing(connect()) as db, db:
            first = db.execute('INSERT INTO notifications(member_id,message) VALUES(?,?)',(self.memberIds[0],'本人未读')).lastrowid
            other = db.execute('INSERT INTO notifications(member_id,message) VALUES(?,?)',(self.memberIds[1],'他人未读')).lastrowid
            old = db.execute("INSERT INTO notifications(member_id,message,read_at) VALUES(?,?,CURRENT_TIMESTAMP)",(self.memberIds[0],'本人已读')).lastrowid
            fresh = db.execute('INSERT INTO notifications(member_id,message) VALUES(?,?)',(self.memberIds[0],'点击后新消息')).lastrowid
        client = self.mobile[0]
        self.assertEqual({row['id'] for row in self.ok(client.get('/api/notifications?unreadOnly=true'))},{first,fresh})
        self.assertEqual(self.ok(client.post('/api/notifications/read-batches',json={'throughId':old}))['count'],1)
        self.assertEqual(self.ok(client.post('/api/notifications/read-batches',json={'throughId':old}))['count'],0)
        self.assertEqual([row['id'] for row in self.ok(client.get('/api/notifications?unreadOnly=true'))],[fresh])
        self.assertIn(other,[row['id'] for row in self.ok(self.mobile[1].get('/api/notifications?unreadOnly=true'))])
        self.assertEqual(len(self.ok(client.get('/api/notifications'))),3)
        self.ok(self.guest.post('/api/notifications/read-batches',json={'throughId':fresh}),401)
        self.ok(client.post('/api/notifications/read-batches',json={'throughId':0}),422)

    def test_plan_deletion_requires_permission_version_and_explicit_confirmation(self):
        activity = self.activity()
        version = self.upload(activity)['id']
        path = f'/api/plan-versions/{version}/deletion'
        payload = {'confirmation':'V1','expectedStatus':'pending','reason':'删除演示版本','confirmed':True}
        self.ok(self.mobile[0].post(path,json=payload),403)
        self.ok(self.managers[1].post(path,json=payload),403)
        self.ok(self.owner.post(path,json={key:value for key,value in payload.items() if key!='confirmed'}),422)
        self.ok(self.owner.post(path,json=payload|{'confirmation':'V2'}),422)
        self.ok(self.owner.post(path,json=payload|{'expectedStatus':'approved'}),409)
        self.ok(self.managers[0].post(path,json=payload))
        self.ok(self.owner.get(f'/api/plan-versions/{version}'),404)
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM plan_version_deletions WHERE version_id=?',(version,)).fetchone()[0],1)

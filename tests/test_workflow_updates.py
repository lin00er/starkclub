"""签到地理围栏、微信订阅队列、任务催办和空目录删除验证；不访问真实微信。"""
import base64,io,time,unittest,zipfile
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import patch
from backend.database import connect
from backend.services.notifications import notify,refresh_due_tasks
from backend.services.wechat_notifications import deliver_notifications
from tests import test_regressions as base


class WorkflowUpdateTests(unittest.TestCase):
    setUp=base.RegressionTests.setUp
    client=base.RegressionTests.client
    member=base.RegressionTests.member
    member_client=base.RegressionTests.member_client
    ok=base.RegressionTests.ok
    activity=base.RegressionTests.activity
    task=base.RegressionTests.task

    def settings(self):
        return {'appId':'wx-demo','appSecret':'test-secret','templateId':'template-demo',
            'fields':{'thing1':'title','thing2':'detail','time3':'time'},'enabled':True}

    def configure(self):
        self.ok(self.owner.put('/api/wechat-notification-settings',json=self.settings()))

    def test_check_in_requires_time_location_accuracy_and_invalidates_old_codes(self):
        activityId=self.activity(self.departments[0])
        now=int(time.time())
        body={'startAt':now-10,'endAt':now+300,'latitude':31.2,'longitude':121.5,'placeName':'示例教室','radiusMeters':500}
        url=f'/api/activities/{activityId}/check-in-settings'
        self.ok(self.managers[1].put(url,json=body),403)
        self.ok(self.mobile[0].put(url,json=body),401)
        self.ok(self.managers[0].put(url,json=body))
        code=self.ok(self.managers[0].post(f'/api/activities/{activityId}/check-in-codes'))['checkInCode']
        payload={'code':code,'latitude':31.2001,'longitude':121.5,'accuracy':10}
        self.ok(self.mobile[0].post('/api/activities/check-ins',json={'code':code}),422)
        self.ok(self.mobile[0].post('/api/activities/check-ins',json=payload|{'latitude':32}),403)
        self.ok(self.mobile[0].post('/api/activities/check-ins',json=payload|{'accuracy':501}),422)
        self.ok(self.mobile[0].post('/api/activities/check-ins',json=payload))
        self.ok(self.mobile[0].post('/api/activities/check-ins',json=payload))
        self.assertEqual(len(self.ok(self.owner.get(f'/api/activities/{activityId}/attendance'))),1)
        self.ok(self.owner.put(url,json=body|{'startAt':now+100,'endAt':now+300}))
        self.ok(self.mobile[0].post('/api/activities/check-ins',json=payload),409)
        code=self.ok(self.owner.post(f'/api/activities/{activityId}/check-in-codes'))['checkInCode']
        self.ok(self.mobile[0].post('/api/activities/check-ins',json=payload|{'code':code}),409)

    def test_task_reminder_is_authorized_throttled_and_deadline_generation_is_idempotent(self):
        taskId=self.task()
        self.ok(self.managers[1].post(f'/api/tasks/{taskId}/reminders'),403)
        self.ok(self.owner.post(f'/api/tasks/{taskId}/reminders'))
        self.ok(self.managers[0].post(f'/api/tasks/{taskId}/reminders'),429)
        with closing(connect()) as db:
            refresh_due_tasks(db)
            count=db.execute('SELECT COUNT(*) FROM notifications').fetchone()[0]
            refresh_due_tasks(db)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM notifications').fetchone()[0],count)
            with db:db.execute("UPDATE tasks SET status='done' WHERE id=?",(taskId,))
        self.ok(self.owner.post(f'/api/tasks/{taskId}/reminders'),409)

    def test_wechat_config_is_president_only_encrypted_and_no_secret_replay(self):
        self.ok(self.managers[0].put('/api/wechat-notification-settings',json=self.settings()),403)
        self.configure()
        settings=self.ok(self.owner.get('/api/wechat-notification-settings'))
        self.assertTrue(settings['hasSecret']);self.assertNotIn('test-secret',str(settings))
        with closing(connect()) as db:
            self.assertNotEqual(db.execute('SELECT app_secret FROM wechat_notification_settings').fetchone()[0],'test-secret')
        self.ok(self.owner.put('/api/wechat-notification-settings',json=self.settings()|{'appSecret':''}))
        self.ok(self.mobile[0].post('/api/wechat-subscriptions',json={'templateId':'template-demo','accepted':True}),409)

    def test_wechat_sends_only_bound_subscribed_members_and_never_duplicates(self):
        self.configure()
        with closing(connect()) as db,db:
            db.execute('UPDATE members SET wechat_open_id=? WHERE id=?',('wx-user-a',self.memberIds[0]))
        self.ok(self.mobile[0].post('/api/wechat-subscriptions',json={'templateId':'template-demo','accepted':True}))
        with closing(connect()) as db,db:
            notify(db,self.memberIds,'任务即将截止，请查看详情','tasks',123,'test-send')
        with closing(connect()) as db,patch('backend.services.wechat_notifications.access_token',return_value='test-token'),patch('backend.services.wechat_notifications.request_json',return_value={'errcode':0}) as sender:
            deliver_notifications(db);deliver_notifications(db)
            self.assertEqual(sender.call_count,1)
            payload=sender.call_args.args[1]
            self.assertEqual(payload['touser'],'wx-user-a')
            self.assertIn('notificationId=',payload['page'])
            self.assertLessEqual(len(payload['data']['thing2']['value']),20)
            states=[row[0] for row in db.execute('SELECT status FROM wechat_message_jobs ORDER BY id')]
            self.assertEqual(states,['sent','skipped'])
            self.assertEqual(db.execute('SELECT credits FROM wechat_subscriptions').fetchone()[0],0)

    def test_wechat_unknown_result_is_not_retried_and_rejection_revokes_credits(self):
        self.configure()
        with closing(connect()) as db,db:db.execute('UPDATE members SET wechat_open_id=? WHERE id=?',('wx-user-a',self.memberIds[0]))
        self.ok(self.mobile[0].post('/api/wechat-subscriptions',json={'templateId':'template-demo','accepted':True}))
        with closing(connect()) as db,db:notify(db,[self.memberIds[0]],'第一次提醒')
        with closing(connect()) as db,patch('backend.services.wechat_notifications.access_token',return_value='token'),patch('backend.services.wechat_notifications.request_json',side_effect=TimeoutError()) as sender:
            deliver_notifications(db);deliver_notifications(db)
            self.assertEqual(sender.call_count,1)
            self.assertEqual(db.execute('SELECT status FROM wechat_message_jobs').fetchone()[0],'unknown')
        self.ok(self.mobile[0].post('/api/wechat-subscriptions',json={'templateId':'template-demo','accepted':True}))
        with closing(connect()) as db,db:notify(db,[self.memberIds[0]],'第二次提醒')
        with closing(connect()) as db,patch('backend.services.wechat_notifications.access_token',return_value='token'),patch('backend.services.wechat_notifications.request_json',return_value={'errcode':43101}):
            deliver_notifications(db)
            self.assertEqual(db.execute('SELECT credits FROM wechat_subscriptions').fetchone()[0],0)

    def test_folder_deletion_requires_president_name_confirmation_and_empty_folder(self):
        folder=self.ok(self.owner.post('/api/document-folders',json={'name':'空目录','category':'会议记录'}))['id']
        path=f'/api/document-folders/{folder}/deletion'
        body={'name':'空目录','confirmed':True}
        self.ok(self.managers[0].post(path,json=body),403)
        self.ok(self.owner.post(path,json=body|{'name':'其他'}),422)
        self.ok(self.owner.post(path,json=body|{'confirmed':False}),422)
        child=self.ok(self.owner.post('/api/document-folders',json={'name':'子目录','category':'会议记录','parentId':folder}))['id']
        self.ok(self.owner.post(path,json=body),409)
        self.ok(self.owner.post(f'/api/document-folders/{child}/deletion',json={'name':'子目录','confirmed':True}))
        self.ok(self.owner.post(path,json=body))
        self.assertEqual(self.ok(self.owner.get('/api/document-folders')),[])

    def test_custom_ai_review_prompt_is_sent_and_saved_without_changing_approval(self):
        from tests.test_activity_plans import ActivityPlanTests
        activity=ActivityPlanTests.activity(self);version=ActivityPlanTests.upload(self,activity)['id']
        self.ok(self.owner.put('/api/model-settings',json={'baseUrl':'http://localhost:9999/v1','modelName':'test'}))
        with patch('backend.services.plan_ai_review.model_client') as client:
            client.return_value.invoke.return_value=SimpleNamespace(content='建议补充宣传物料预算')
            self.ok(self.managers[0].post(f'/api/plan-versions/{version}/ai-reviews',json={'prompt':'重点核对宣传物料预算'}))
            self.assertIn('重点核对宣传物料预算',str(client.return_value.invoke.call_args))
        detail=self.ok(self.mobile[0].get(f'/api/plan-versions/{version}'))
        self.assertEqual(detail['ai_review']['prompt'],'重点核对宣传物料预算')
        self.assertEqual(detail['approval_status'],'pending')

    def test_docx_original_preview_uses_local_assets_and_sandbox(self):
        payload=io.BytesIO()
        with zipfile.ZipFile(payload,'w') as archive:archive.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:t>&lt;img onerror=bad()&gt;</w:t></w:p></w:document>')
        result=self.ok(self.owner.post('/api/documents',params={'name':'测试.docx','category':'会议记录','access':'members'},content=payload.getvalue()))
        response=self.owner.get(f"/api/documents/{result['id']}/preview")
        self.assertIn('docx.renderAsync',response.text);self.assertNotIn('<img onerror',response.text)
        self.assertIn('sandbox allow-scripts',response.headers['content-security-policy'])
        self.assertNotIn("connect-src *",response.headers['content-security-policy'])
        self.assertEqual(self.guest.get('/api/preview-assets/docx-preview.min.js').status_code,200)
        self.ok(self.guest.get('/api/preview-assets/secret.key'),404)

"""借用凭据、原页预览及活动前一天通知的权限与状态回归。"""
import base64
import io
import time
import unittest
import zipfile
from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from backend.database import connect, initialize_database
from backend.services.notifications import refresh_activity_reminders
from tests import test_regressions as base


class WorkspaceExtensionTests(unittest.TestCase):
    setUp = base.RegressionTests.setUp
    client = base.RegressionTests.client
    member = base.RegressionTests.member
    member_client = base.RegressionTests.member_client
    ok = base.RegressionTests.ok
    activity = base.RegressionTests.activity

    def file(self, name, content=b'example'):
        return {'name': name, 'base64': base64.b64encode(content).decode()}

    def loan(self, files):
        self.ok(self.owner.post('/api/inventory', json={'name':'测试投影仪','quantity':10}))
        resourceId = self.ok(self.owner.get('/api/inventory'))[0]['id']
        return self.mobile[0].post('/api/loans', json={'resourceId':resourceId,'quantity':1,'purpose':'例会',
            'returnDeadline':int(time.time())+86400, 'attachments': files})

    def test_loan_files_follow_list_permissions_and_remain_after_approval(self):
        loanId = self.ok(self.loan([self.file('说明.txt', b'<script>bad()</script>'),self.file('图片.webp')]))['id']
        row = self.ok(self.mobile[0].get('/api/loans'))[0]
        self.assertEqual(len(row['files']), 2)
        fileId = row['files'][0]['id']
        for client in (self.mobile[0], self.managers[0], self.owner):
            preview = client.get(f'/api/loan-files/{fileId}?preview=true')
            self.assertEqual(preview.status_code, 200)
            self.assertIn('&lt;script&gt;', preview.text)
            self.assertIn("default-src 'none'", preview.headers['Content-Security-Policy'])
            self.assertEqual(client.get(f'/api/loan-files/{fileId}').content, b'<script>bad()</script>')
        for client in (self.mobile[1], self.managers[1]):
            self.ok(client.get(f'/api/loan-files/{fileId}?preview=true'), 404)
            self.ok(client.get(f'/api/loan-files/{fileId}'), 404)
        self.ok(self.owner.put(f'/api/loans/{loanId}/status',json={'status':'approved'}))
        self.assertEqual(self.mobile[0].get(f'/api/loan-files/{fileId}?preview=true').status_code,200)
        initialize_database()
        self.assertEqual(self.mobile[0].get(f'/api/loan-files/{fileId}').status_code,200)

    def test_loan_invalid_files_are_atomic_and_formats_are_bounded(self):
        for files in ([self.file('bad.exe')], [self.file('../image.webp')], [self.file('a.txt')]*6,
                      [self.file('big.mp4', b'x'*(3*1024*1024))]*4):
            response = self.loan(files)
            self.assertEqual(response.status_code,422,response.text)
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM loans').fetchone()[0],0)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM loan_files').fetchone()[0],0)
        for suffix, media in [('mp4','video/mp4'),('mp3','audio/mpeg'),('pdf','application/pdf'),('gif','image/gif')]:
            self.ok(self.loan([self.file('凭据.'+suffix)]))
            fileId = self.ok(self.mobile[0].get('/api/loans'))[0]['files'][0]['id']
            preview = self.mobile[0].get(f'/api/loan-files/{fileId}?preview=true')
            self.assertEqual(preview.status_code,200)
            self.assertTrue(preview.headers['content-type'].startswith(media))
            self.assertIn('inline',preview.headers['Content-Disposition'])

    def test_office_previews_extract_text_without_running_markup(self):
        output=io.BytesIO()
        with zipfile.ZipFile(output,'w') as archive:
            archive.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:t>&lt;img onerror=bad()&gt;</w:t></w:p></w:document>')
        self.ok(self.loan([self.file('凭据.docx',output.getvalue())]))
        fileId=self.ok(self.mobile[0].get('/api/loans'))[0]['files'][0]['id']
        preview=self.owner.get(f'/api/loan-files/{fileId}?preview=true')
        self.assertEqual(preview.status_code,200)
        self.assertIn('docx.renderAsync',preview.text)
        self.assertNotIn('<img',preview.text)

    def test_activity_reminders_timing_scope_dedupe_and_reschedule(self):
        activityId=self.activity(self.departments[0])
        now=int(time.time())
        with closing(connect()) as db,db:
            db.execute('UPDATE activities SET start_at=?,end_at=? WHERE id=?',(now+86400,now+90000,activityId))
        with patch('backend.services.notifications.time.time',return_value=now-1):
            with closing(connect()) as db: refresh_activity_reminders(db)
        with closing(connect()) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM notification_context WHERE dedupe_key LIKE '%day_before'").fetchone()[0],0)
        def run():
            with closing(connect()) as db: refresh_activity_reminders(db)
        with patch('backend.services.notifications.time.time',return_value=now):
            with ThreadPoolExecutor(max_workers=3) as pool: list(pool.map(lambda _:run(),range(3)))
        with closing(connect()) as db:
            rows=db.execute("""SELECT n.member_id,n.message FROM notifications n JOIN notification_context c ON c.id=n.id
                               WHERE c.dedupe_key LIKE '%day_before'""").fetchall()
            recipients={row['member_id'] for row in rows}
            allowed={row['id'] for row in db.execute("SELECT id FROM members WHERE active=1 AND (role='president' OR department_id=?)",(self.departments[0],))}
            self.assertEqual(recipients,allowed)
            self.assertEqual(len(rows),len(allowed))
            self.assertTrue(all('北京时间' in row['message'] for row in rows))
            db.execute('UPDATE activities SET start_at=?,end_at=? WHERE id=?',(now+3600,now+7200,activityId));db.commit()
        with patch('backend.services.notifications.time.time',return_value=now):run()
        with closing(connect()) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM notification_context WHERE dedupe_key LIKE '%day_before'").fetchone()[0],len(allowed)*2)

    def test_pending_rejected_started_and_inactive_members_receive_no_reminder(self):
        activityId=self.activity(self.departments[0]);now=int(time.time())
        for status,start in [('pending',now+3600),('rejected',now+3600),('approved',now-1)]:
            with closing(connect()) as db,db:
                db.execute('UPDATE activities SET status=?,start_at=?,end_at=? WHERE id=?',(status,start,now+7200,activityId))
            with closing(connect()) as db: refresh_activity_reminders(db)
        with closing(connect()) as db,db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM notification_context WHERE dedupe_key LIKE '%day_before'").fetchone()[0],0)
            db.execute('UPDATE members SET active=0 WHERE id=?',(self.memberIds[0],))
            db.execute('UPDATE activities SET start_at=?,end_at=? WHERE id=?',(now+3600,now+7200,activityId))
        with closing(connect()) as db: refresh_activity_reminders(db)
        with closing(connect()) as db:
            self.assertEqual(db.execute("""SELECT COUNT(*) FROM notification_context c JOIN notifications n ON n.id=c.id
                WHERE c.dedupe_key LIKE '%day_before' AND n.member_id=?""",(self.memberIds[0],)).fetchone()[0],0)

    def test_background_reminder_runs_without_client_notification_queries(self):
        import threading
        from fastapi.testclient import TestClient
        from backend.main import app
        activityId=self.activity(self.departments[0]);now=int(time.time())
        with closing(connect()) as db,db:
            db.execute('UPDATE activities SET start_at=?,end_at=? WHERE id=?',(now+3600,now+7200,activityId))
        completed=threading.Event()
        def refresh(db):
            refresh_activity_reminders(db)
            completed.set()
        with patch('backend.main.refresh_activity_reminders',side_effect=refresh):
            with TestClient(app):
                self.assertTrue(completed.wait(4))
        with closing(connect()) as db:
            self.assertGreater(db.execute("SELECT COUNT(*) FROM notification_context WHERE dedupe_key LIKE '%day_before'").fetchone()[0],0)

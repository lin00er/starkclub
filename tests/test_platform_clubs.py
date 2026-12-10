"""隔离验证个人注册、多社团身份、一次性邀请、跨社团文件与会话边界。"""
import os
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.main import app
from backend.database import connect, initialize_database
from backend.routes.documents import storage_path
from backend.services.admin_auth import bootstrap_president, digest
from backend.services.knowledge import secret_cipher
from backend.services.platform_accounts import find_club, use_club, platform_database
from backend.services.wechat_notifications import wechat_credentials


class PlatformClubTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        environment = patch.dict(os.environ, {
            'STACKCLUB_DB_PATH': self.temp.name + '/legacy.sqlite3',
            'STACKCLUB_UPLOAD_DIR': self.temp.name + '/legacy-uploads',
            'STACKCLUB_CLUBS_DIR': self.temp.name + '/clubs',
            'STACKCLUB_WECHAT_APP_ID': 'legacy-app',
            'STACKCLUB_WECHAT_APP_SECRET': 'legacy-secret',
        })
        environment.start()
        self.addCleanup(environment.stop)
        initialize_database()
        self.owner = self.browser()
        self.guest = self.browser()

    def browser(self):
        client = TestClient(app)
        self.addCleanup(client.close)
        return client

    def ok(self, response, status=200):
        self.assertEqual(response.status_code, status, response.text)
        self.assertEqual(response.json()['code'], 0 if status == 200 else status)
        return response.json()['data']

    def register(self, browser, username='alice'):
        return self.ok(browser.post('/api/platform/registrations', json={
            'username': username, 'displayName': username, 'password': 'testing-password', 'confirmPassword': 'testing-password'}))

    def create(self, browser, code='club-one'):
        return self.ok(browser.post('/api/platform/clubs', json={'code': code, 'name': code, 'description': '测试社团'}))

    def enter(self, browser, code='club-one'):
        return self.ok(browser.post('/api/platform/clubs/' + code + '/sessions'))

    def invite(self, browser, code='club-one', **values):
        return self.ok(browser.post('/api/c/' + code + '/club-invitations', json=values))['code']

    def test_registration_validates_fields_and_grants_no_club_access(self):
        data = self.register(self.owner)
        self.assertTrue(data['platformOnly'])
        self.assertNotIn('role', data)
        self.assertNotIn('password', data)
        self.assertIn('HttpOnly', self.owner.post('/api/platform/sessions', json={'username': 'ALICE', 'password': 'testing-password'}).headers['set-cookie'])
        self.assertEqual(self.ok(self.owner.get('/api/platform/clubs')), [])
        self.ok(self.owner.get('/api/members'), 401)
        self.ok(self.guest.post('/api/platform/clubs', json={'name': '无权限', 'code': 'invalid'}), 401)
        self.ok(self.guest.post('/api/platform/registrations', json={
            'username': 'Alice', 'displayName': '冒名', 'password': 'testing-password', 'confirmPassword': 'testing-password'}), 409)
        for extra in [{'role': 'president'}, {'password': 'short'}, {'confirmPassword': 'different-password'}, {'username': 'bad/name'}]:
            self.ok(self.guest.post('/api/platform/registrations', json={
                'username': 'other', 'displayName': '测试', 'password': 'testing-password', 'confirmPassword': 'testing-password', **extra}), 422)
        with platform_database() as db:
            self.assertNotIn('testing-password', db.execute('SELECT password_hash FROM users').fetchone()[0])

    def test_creator_is_president_and_same_person_can_create_multiple_clubs(self):
        self.register(self.owner)
        for code in ['club-one', 'club-two']:
            self.create(self.owner, code)
            self.assertEqual(self.enter(self.owner, code)['originalRole'], 'president')
            self.assertEqual(self.ok(self.owner.get('/api/c/' + code + '/clubs/current'))['name'], code)
        self.assertEqual(len(self.ok(self.owner.get('/api/platform/clubs'))), 2)
        self.ok(self.owner.post('/api/platform/clubs', json={'code': 'club-one', 'name': '重复'}), 409)
        self.ok(self.owner.post('/api/platform/clubs', json={'code': '../legacy', 'name': '路径'}), 422)
        self.ok(self.owner.get('/api/c/not-found/members'), 404)
        self.ok(self.owner.get('/api/c/club-one/platform/clubs'), 404)

    def test_invitation_joins_as_member_only_and_is_single_use(self):
        self.register(self.owner)
        self.create(self.owner)
        self.enter(self.owner)
        department = self.ok(self.owner.post('/api/c/club-one/departments', json={'name': '技术部'}))['id']
        code = self.invite(self.owner, departmentId=department)
        self.register(self.guest, 'bob')
        self.ok(self.guest.post('/api/platform/clubs/club-one/sessions'), 403)
        self.ok(self.guest.post('/api/platform/club-memberships', json={'invitation': code, 'role': 'president'}), 422)
        self.ok(self.guest.post('/api/platform/club-memberships', json={'invitation': code}))
        member = self.enter(self.guest)
        self.assertEqual(member['role'], 'member')
        self.assertTrue(member['planningOnly'])
        self.assertTrue(member['basicMember'])
        self.ok(self.guest.get('/api/c/club-one/members'), 401)
        self.ok(self.guest.post('/api/c/club-one/club-invitations', json={}), 401)
        third = self.browser()
        self.register(third, 'carol')
        self.ok(third.post('/api/platform/club-memberships', json={'invitation': code}), 403)
        with use_club(find_club('club-one')), closing(connect()) as db:
            row = db.execute('SELECT role,department_id FROM members WHERE id=?', (member['id'],)).fetchone()
            self.assertEqual(tuple(row), ('member', department))
            self.assertIsNone(db.execute('SELECT 1 FROM admin_credentials WHERE id=?', (member['id'],)).fetchone())

    def test_revoked_expired_and_changed_issuer_invitations_are_rejected(self):
        self.register(self.owner)
        self.create(self.owner)
        self.enter(self.owner)
        self.register(self.guest, 'bob')
        codes = [self.invite(self.owner) for _ in range(3)]
        listing = self.ok(self.owner.get('/api/c/club-one/club-invitations'))
        self.assertTrue(all('code_hash' not in row and 'code' not in row for row in listing))
        self.ok(self.owner.delete('/api/c/club-one/club-invitations/' + str(listing[-1]['id'])))
        with platform_database() as db, db:
            db.execute('UPDATE invitations SET expires_at=0 WHERE code_hash=?', (digest(codes[1]),))
        for code in codes[:2]:
            self.ok(self.guest.post('/api/platform/club-memberships', json={'invitation': code}), 403)
        with use_club(find_club('club-one')), closing(connect()) as db, db:
            db.execute("UPDATE members SET role='member' WHERE id=1")
        self.ok(self.guest.post('/api/platform/club-memberships', json={'invitation': codes[2]}), 403)

    def test_invite_concurrent_redemption_has_exactly_one_winner(self):
        self.register(self.owner)
        self.create(self.owner)
        self.enter(self.owner)
        invitation = self.invite(self.owner)
        contestants = [self.guest, self.browser()]
        for browser, name in zip(contestants, ['bob', 'carol']):
            self.register(browser, name)
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(lambda browser: browser.post('/api/platform/club-memberships', json={'invitation': invitation}), contestants))
        self.assertEqual(sorted(response.status_code for response in responses), [200, 403])
        with platform_database() as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM memberships').fetchone()[0], 2)

    def test_club_data_files_keys_and_browser_cookies_are_isolated(self):
        self.register(self.owner)
        self.create(self.owner)
        self.enter(self.owner)
        self.register(self.guest, 'bob')
        self.create(self.guest, 'club-two')
        self.enter(self.guest, 'club-two')
        for browser, code, content in [(self.owner, 'club-one', b'first-club'), (self.guest, 'club-two', b'second-club')]:
            self.ok(browser.post('/api/c/' + code + '/departments', json={'name': code}))
            with use_club(find_club(code)), closing(connect()) as db, db:
                target = storage_path('identical-storage-key')
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(content)
                db.execute("INSERT INTO documents(owner_id,name,category,access,storage_key,content_type,size,approval_status) VALUES(1,'测试.txt','规章制度','members',?,'text/plain',?,'approved')", ('identical-storage-key', len(content)))
                self.assertEqual(wechat_credentials(db), ('', ''))
                cipher = secret_cipher()
                if code == 'club-one':
                    secret = cipher.encrypt(b'private-key')
                else:
                    from cryptography.fernet import InvalidToken
                    with self.assertRaises(InvalidToken):
                        cipher.decrypt(secret)
            self.assertEqual(browser.get('/api/c/' + code + '/documents/1/content').content, content)
        self.assertEqual(self.ok(self.owner.get('/api/c/club-one/departments'))[0]['name'], 'club-one')
        self.ok(self.owner.get('/api/c/club-two/departments'), 401)
        self.ok(self.owner.get('/api/c/club-two/documents/1/content'), 401)
        self.ok(self.owner.get('/api/documents/1/content'), 401)
        self.assertIsNone(self.owner.cookies.get('stackclub_admin'))
        self.assertIsNotNone(self.owner.cookies.get('stackclub_admin_club-one'))
        stolen = self.browser()
        stolen.cookies.set('stackclub_admin_club-two', self.owner.cookies.get('stackclub_admin_club-one'))
        self.ok(stolen.get('/api/c/club-two/departments'), 401)

    def test_removed_member_cannot_enter_and_invitation_does_not_restore_membership(self):
        self.register(self.owner)
        self.create(self.owner)
        self.enter(self.owner)
        self.register(self.guest, 'bob')
        self.ok(self.guest.post('/api/platform/club-memberships', json={'invitation': self.invite(self.owner)}))
        member = self.enter(self.guest)
        with use_club(find_club('club-one')), closing(connect()) as db, db:
            db.execute('UPDATE members SET active=0 WHERE id=?', (member['id'],))
        self.assertEqual(self.ok(self.guest.get('/api/platform/clubs')), [])
        self.ok(self.guest.post('/api/platform/clubs/club-one/sessions'), 403)
        self.ok(self.guest.get('/api/c/club-one/workspace-sessions/current'), 401)
        self.ok(self.guest.post('/api/platform/club-memberships', json={'invitation': self.invite(self.owner)}), 409)

    def test_account_change_revokes_all_clubs_and_devices_but_club_cannot_reset_global_account(self):
        self.register(self.owner)
        self.create(self.owner)
        self.enter(self.owner)
        self.create(self.owner, 'club-two')
        self.enter(self.owner, 'club-two')
        other = self.browser()
        self.ok(other.post('/api/platform/sessions', json={'username': 'alice', 'password': 'testing-password'}))
        self.enter(other)
        self.assertTrue(self.ok(self.owner.get('/api/c/club-one/account-settings'))['platformAccount'])
        self.ok(self.owner.put('/api/c/club-one/account-settings', json={'currentPassword': 'wrong', 'newPassword': 'updated-password', 'confirmPassword': 'updated-password'}), 403)
        self.ok(self.owner.put('/api/c/club-one/account-settings', json={'currentPassword': 'testing-password', 'newPassword': 'updated-password', 'confirmPassword': 'updated-password'}))
        for browser, code in [(self.owner, 'club-one'), (self.owner, 'club-two'), (other, 'club-one')]:
            self.ok(browser.get('/api/c/' + code + '/workspace-sessions/current'), 401)
            self.ok(browser.get('/api/platform/sessions/current'), 401)
        self.ok(other.post('/api/platform/sessions', json={'username': 'alice', 'password': 'testing-password'}), 401)
        self.ok(other.post('/api/platform/sessions', json={'username': 'alice', 'password': 'updated-password'}))

    def test_platform_logout_only_revokes_current_browser_and_legacy_login_still_works(self):
        self.register(self.owner)
        self.create(self.owner)
        self.enter(self.owner)
        other = self.browser()
        self.ok(other.post('/api/platform/sessions', json={'username': 'alice', 'password': 'testing-password'}))
        self.enter(other)
        self.ok(self.owner.delete('/api/platform/sessions/current'))
        self.ok(self.owner.get('/api/c/club-one/workspace-sessions/current'), 401)
        self.ok(other.get('/api/c/club-one/workspace-sessions/current'))
        with closing(connect()) as db:
            bootstrap_president(db, 'legacy', 'testing-password')
        legacy = self.browser()
        self.ok(legacy.post('/api/workspace-sessions', json={'username': 'legacy', 'password': 'testing-password'}))
        self.ok(legacy.get('/api/workspace-sessions/current'))
        self.ok(legacy.get('/api/c/club-one/workspace-sessions/current'), 401)

    def test_platform_registration_and_invitation_failures_are_rate_limited(self):
        for _ in range(20):
            self.ok(self.guest.post('/api/platform/sessions', json={'username': 'no-user', 'password': 'bad-password'}), 401)
        self.ok(self.guest.post('/api/platform/sessions', json={'username': 'no-user', 'password': 'bad-password'}), 429)
        self.register(self.guest, 'bob')
        for _ in range(10):
            self.ok(self.guest.post('/api/platform/club-memberships', json={'invitation': 'invalid'}), 403)
        self.ok(self.guest.post('/api/platform/club-memberships', json={'invitation': 'invalid'}), 429)

    def test_basic_member_can_handle_own_tasks_and_requests_without_management_permissions(self):
        import base64
        self.register(self.owner)
        self.create(self.owner)
        self.enter(self.owner)
        departmentId = self.ok(self.owner.post('/api/c/club-one/departments', json={'name':'技术部'}))['id']
        self.register(self.guest, 'bob')
        self.ok(self.guest.post('/api/platform/club-memberships', json={'invitation':self.invite(self.owner,departmentId=departmentId)}))
        member = self.enter(self.guest)
        self.assertTrue(member['basicMember'])
        with use_club(find_club('club-one')), closing(connect()) as db, db:
            ownTask = db.execute("INSERT INTO tasks(creator_id,assignee_id,department_id,title,requirements,deadline) VALUES(1,?,?,'本人任务','交付说明',?)", (member['id'],departmentId,int(time.time())+3600)).lastrowid
            otherTask = db.execute("INSERT INTO tasks(creator_id,assignee_id,department_id,title,requirements,deadline) VALUES(1,1,?,'他人任务','私有任务',?)", (departmentId,int(time.time())+3600)).lastrowid
            db.execute("INSERT INTO activities(organizer_id,title,location,start_at,end_at,check_in_start,check_in_end,status) VALUES(1,'公开活动','图书馆',100,200,100,200,'approved')")
            db.execute("INSERT INTO activities(organizer_id,title,location,start_at,end_at,check_in_start,check_in_end,status) VALUES(1,'待审活动','图书馆',100,200,100,200,'pending')")
            for name,access,approval in [('公共.txt','members','approved'),('私密.txt','admins','approved'),('待审.txt','members','pending')]:
                target=storage_path(name);target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(b'test')
                db.execute('INSERT INTO documents(owner_id,name,category,access,storage_key,content_type,size,approval_status) VALUES(1,?,?,?,?,?,?,?)',(name,'规章制度',access,name,'text/plain',4,approval))
        prefix='/api/c/club-one'
        self.assertEqual([item['id'] for item in self.ok(self.guest.get(prefix+'/tasks'))],[ownTask])
        self.ok(self.guest.put(prefix+f'/tasks/{ownTask}/status',json={'status':'doing'}))
        self.ok(self.guest.put(prefix+f'/tasks/{ownTask}/status',json={'status':'review','text':'已完成交付'}))
        self.ok(self.guest.put(prefix+f'/tasks/{otherTask}/status',json={'status':'doing'}),403)
        self.assertEqual([item['title'] for item in self.ok(self.guest.get(prefix+'/activities'))],['公开活动'])
        self.assertEqual([item['name'] for item in self.ok(self.guest.get(prefix+'/documents'))],['公共.txt'])
        self.ok(self.guest.get(prefix+'/documents/2/content'),404)
        self.ok(self.guest.get(prefix+'/documents/3/content'),404)
        self.ok(self.owner.post(prefix+'/inventory',json={'name':'相机','quantity':3}))
        resourceId=self.ok(self.owner.get(prefix+'/inventory'))[0]['id']
        self.assertEqual(self.ok(self.guest.get(prefix+'/inventory'))[0]['available'],3)
        reviewers=self.ok(self.guest.get(prefix+'/approval-reviewers',params={'kind':'loans'}))
        self.assertEqual([row['id'] for row in reviewers],[1])
        loanId=self.ok(self.guest.post(prefix+'/loans',json={'resourceId':resourceId,'quantity':1,'purpose':'拍摄','reviewerId':1}))['id']
        self.assertEqual([item['id'] for item in self.ok(self.guest.get(prefix+'/loans'))],[loanId])
        self.ok(self.guest.put(prefix+f'/loans/{loanId}/status',json={'status':'approved'}),401)
        expenseId=self.ok(self.guest.post(prefix+'/reimbursements',json={'amountCents':100,'purpose':'打印','reviewerId':1,'expenseStartDate':'2026-12-10','expenseEndDate':'2026-12-10','attachments':[{'name':'凭证.txt','base64':base64.b64encode(b'test receipt').decode()}]}))['id']
        self.assertEqual([item['id'] for item in self.ok(self.guest.get(prefix+'/reimbursements'))],[expenseId])
        self.assertEqual(self.ok(self.guest.get(prefix+'/my-todos'))['pendingReviews'],[])
        for path in ['/members','/permissions','/account-reset-targets','/club-invitations']:
            self.ok(self.guest.get(prefix+path),401)
        self.ok(self.guest.post(prefix+'/inventory',json={'name':'越权','quantity':1}),401)
        self.ok(self.guest.post(prefix+'/tasks',json={'title':'越权分配','requirements':'不可执行','deadline':int(time.time())+1000,'assigneeId':1,'departmentId':departmentId}),401)

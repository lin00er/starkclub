"""隔离验证统一登录的真实身份、权限及退出会话撤销。"""
import unittest
from contextlib import closing

from backend.database import connect
from backend.services.admin_auth import digest
from tests import test_regressions as base


class WorkspaceSessionTests(unittest.TestCase):
    setUp = base.RegressionTests.setUp
    client = base.RegressionTests.client
    member = base.RegressionTests.member
    member_client = base.RegressionTests.member_client
    ok = base.RegressionTests.ok

    def test_admin_logout_revokes_only_current_session_and_is_idempotent(self):
        token = self.owner.cookies.get('stackclub_admin')
        other = self.client()
        self.ok(other.post('/api/workspace-sessions', json={'username': 'owner', 'password': 'integration-password'}))
        response = self.owner.delete('/api/admin-sessions/current')
        self.ok(response)
        self.assertIn('Max-Age=0', response.headers['set-cookie'])
        self.assertIsNone(self.owner.cookies.get('stackclub_admin'))
        self.ok(self.owner.get('/api/workspace-sessions/current'), 401)
        replay = self.client()
        replay.cookies.set('stackclub_admin', token)
        self.ok(replay.get('/api/workspace-sessions/current'), 401)
        self.ok(replay.delete('/api/admin-sessions/current'))
        self.ok(self.guest.delete('/api/admin-sessions/current'))
        self.assertEqual(self.ok(other.get('/api/workspace-sessions/current'))['role'], 'president')
        with closing(connect()) as db:
            self.assertIsNone(db.execute('SELECT 1 FROM admin_sessions WHERE token_hash=?', (digest(token),)).fetchone())

    def test_unified_login_preserves_president_manager_and_specialist_identity(self):
        for username, role in [('owner', 'president'), ('manager0', 'department_admin')]:
            browser = self.client()
            browser.cookies.set('stackclub_planning', 'obsolete', domain='testserver.local', path='/')
            response = browser.post('/api/workspace-sessions', json={'username': username, 'password': 'integration-password'})
            account = self.ok(response)
            self.assertEqual(account['role'], role)
            self.assertNotIn('planningOnly', account)
            self.assertNotIn('token', account)
            self.assertIn('HttpOnly', response.headers['set-cookie'])
            self.assertIsNone(browser.cookies.get('stackclub_planning'))
            self.ok(browser.get('/api/members'))
        for index, specialty in enumerate(['finance', 'assets']):
            memberId = self.memberIds[index]
            self.ok(self.owner.put(f'/api/members/{memberId}/manager-credentials', json={
                'username': 'specialist-' + specialty, 'password': 'integration-password', 'assignment': specialty}))
            browser = self.client()
            account = self.ok(browser.post('/api/workspace-sessions', json={
                'username': 'specialist-' + specialty, 'password': 'integration-password'}))
            self.assertEqual(account['specialty'], specialty)
            self.assertEqual(account['originalRole'], 'member')
            self.assertNotIn('planningOnly', account)
            self.ok(browser.get('/api/permissions'), 403)

    def test_unified_plain_member_keeps_collaboration_isolation_and_logout(self):
        credentials = self.ok(self.owner.post('/api/member-account-batches', json={'memberIds': [self.memberIds[0]]}))[0]
        browser = self.client()
        browser.cookies.set('stackclub_admin', 'obsolete', domain='testserver.local', path='/')
        account = self.ok(browser.post('/api/workspace-sessions', json={key: credentials[key] for key in ['username', 'password']}))
        self.assertTrue(account['planningOnly'])
        self.assertEqual(account['role'], 'member')
        self.assertIsNone(browser.cookies.get('stackclub_admin'))
        self.ok(browser.get('/api/members'), 401)
        self.ok(browser.get('/api/admin-sessions/current'), 401)
        self.assertEqual(self.ok(browser.get('/api/workspace-sessions/current'))['id'], self.memberIds[0])
        token = browser.cookies.get('stackclub_planning')
        self.ok(browser.delete('/api/planning-sessions/current'))
        browser.cookies.set('stackclub_planning', token)
        self.ok(browser.get('/api/workspace-sessions/current'), 401)
        with closing(connect()) as db:
            self.assertIsNone(db.execute('SELECT 1 FROM admin_credentials WHERE id=?', (self.memberIds[0],)).fetchone())

    def test_unified_default_authorization_keeps_member_identity(self):
        credentials = self.ok(self.owner.post('/api/member-account-batches', json={'memberIds': [self.memberIds[0]]}))[0]
        self.ok(self.owner.put('/api/permission-defaults/global', json={
            'enabled': True, 'grants': [{'code': 'members.read', 'scope': 'department'}], 'revision': 0, 'confirmed': True, 'reason': '验证统一登录'}))
        browser = self.client()
        account = self.ok(browser.post('/api/workspace-sessions', json={key: credentials[key] for key in ['username', 'password']}))
        self.assertEqual(account['role'], 'member')
        self.assertEqual(account['originalRole'], 'member')
        self.assertNotIn('planningOnly', account)
        self.assertTrue(all(item['department_id'] == self.departments[0] for item in self.ok(browser.get('/api/members'))))
        self.ok(browser.get('/api/permissions'), 403)
        self.ok(browser.delete('/api/admin-sessions/current'))
        self.ok(browser.get('/api/workspace-sessions/current'), 401)

    def test_unified_wrong_password_and_inactive_account_create_no_sessions(self):
        credentials = self.ok(self.owner.post('/api/member-account-batches', json={'memberIds': [self.memberIds[0]]}))[0]
        with closing(connect()) as db:
            counts = [db.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0] for table in ['admin_sessions', 'member_sessions']]
        for username in ['owner', credentials['username'], 'unknown']:
            self.ok(self.guest.post('/api/workspace-sessions', json={'username': username, 'password': 'wrong'}), 401)
        with closing(connect()) as db, db:
            self.assertEqual(counts, [db.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0] for table in ['admin_sessions', 'member_sessions']])
            db.execute('UPDATE members SET active=0 WHERE id=?', (self.memberIds[0],))
        self.ok(self.guest.post('/api/workspace-sessions', json={key: credentials[key] for key in ['username', 'password']}), 401)
        self.assertIsNone(self.guest.cookies.get('stackclub_admin'))
        self.assertIsNone(self.guest.cookies.get('stackclub_planning'))

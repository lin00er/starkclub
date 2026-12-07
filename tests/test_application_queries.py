"""批量招新查询验证：限定候选集合、旧部门兼容及查询数量不随名单逐条增长。"""
import json
import unittest
from contextlib import closing

from backend.database import connect
from backend.routes.recruitment import review_candidates, session_result
from backend.services.application_queries import department_choices, with_department_choices
from tests import test_regressions as base


class ApplicationQueryTests(unittest.TestCase):
    setUp = base.RegressionTests.setUp
    client = base.RegressionTests.client
    member = base.RegressionTests.member
    member_client = base.RegressionTests.member_client
    ok = base.RegressionTests.ok
    application = base.RegressionTests.application

    def test_department_choices_batching_keeps_order_and_legacy_fallback(self):
        with closing(connect()) as db, db:
            ids = [db.execute(
                'INSERT INTO applications(lookup_hash,display_name,contact,introduction,department_id) VALUES(?,?,?,?,?)',
                (f'batch-{index}', '演示报名', 'demo', '批量查询测试', self.departments[0]),
            ).lastrowid for index in range(405)]
            for departmentId in reversed(self.departments):
                db.execute('INSERT INTO application_departments(application_id,department_id) VALUES(?,?)', (ids[0], departmentId))
            queries = []
            db.set_trace_callback(queries.append)
            choices = department_choices(db, ids + ids[:2])
            db.set_trace_callback(None)
            self.assertEqual(len([query for query in queries if query.lstrip().startswith('SELECT')]), 2)
            self.assertEqual([item['id'] for item in choices[ids[0]]], list(reversed(self.departments)))
            legacy = {'id': ids[-1], 'department_id': self.departments[0], 'department_name': '技术'}
            self.assertEqual(with_department_choices(legacy, choices)['department_names'], ['技术'])
            self.assertNotIn('department_names', legacy)
            self.assertEqual(department_choices(db, []), {})

    def test_candidate_cache_avoids_per_session_queries_and_excludes_unselected(self):
        ids = [self.application(), self.application()]
        other = self.application()
        with closing(connect()) as db, db:
            db.execute('UPDATE applications SET department_id=? WHERE id=?', (self.departments[0], ids[0]))
            for departmentId in reversed(self.departments):
                db.execute('INSERT INTO application_departments(application_id,department_id) VALUES(?,?)', (ids[1], departmentId))
            sessionId = db.execute('INSERT INTO resume_review_sessions(owner_id,application_ids_json) VALUES(?,?)', (1, json.dumps(list(reversed(ids))))).lastrowid
            row = db.execute('SELECT * FROM resume_review_sessions WHERE id=?', (sessionId,)).fetchone()
            queries = []
            db.set_trace_callback(queries.append)
            candidates = review_candidates(db, ids)
            for _ in range(30):
                result = session_result(db, row, False, candidates)
            db.set_trace_callback(None)
            self.assertEqual(len([query for query in queries if query.lstrip().startswith('SELECT')]), 2)
            self.assertNotIn(other, candidates)
            self.assertEqual([item['id'] for item in result['candidates']], ids)
            self.assertEqual(candidates[ids[1]]['department_ids'], list(reversed(self.departments)))
            self.assertEqual(candidates[ids[1]]['department_name'], '运营、技术')
            self.assertEqual(candidates[ids[0]]['department_name'], '技术')
            self.assertEqual(result['messages'], [])

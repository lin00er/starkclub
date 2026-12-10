"""单条和批量借用均按可用库存校验，批量失败不创建部分记录。"""
import unittest
from contextlib import closing
from backend.database import connect
from tests import test_regressions as base


class InventoryAvailabilityTests(unittest.TestCase):
    setUp=base.RegressionTests.setUp
    client=base.RegressionTests.client
    member=base.RegressionTests.member
    member_client=base.RegressionTests.member_client
    ok=base.RegressionTests.ok

    def test_borrowed_stock_is_unavailable_for_single_and_batch_requests(self):
        for name in ['相机','支架']:
            self.ok(self.owner.post('/api/inventory',json={'name':name,'quantity':3}))
        first,second=self.ok(self.owner.get('/api/inventory'))
        body={'resourceId':first['id'],'quantity':2,'purpose':'测试借用','departmentId':self.departments[0]}
        loan=self.ok(self.owner.post('/api/loans',json=body))['id']
        self.ok(self.owner.put(f'/api/loans/{loan}/status',json={'status':'approved'}))
        self.ok(self.owner.post('/api/loans',json=body),422)
        with closing(connect()) as db:before=db.execute('SELECT COUNT(*) FROM loans').fetchone()[0]
        batch={'items':[{'resourceId':second['id'],'quantity':1},{'resourceId':first['id'],'quantity':2}],
               'purpose':'批量库存测试','departmentId':self.departments[0]}
        self.ok(self.owner.post('/api/loan-application-batches',json=batch),422)
        with closing(connect()) as db:self.assertEqual(db.execute('SELECT COUNT(*) FROM loans').fetchone()[0],before)
        body['quantity']=1
        remaining=self.ok(self.owner.post('/api/loans',json=body))['id']
        self.ok(self.owner.put(f'/api/loans/{remaining}/status',json={'status':'approved'}))
        self.ok(self.owner.post('/api/loans',json=body),422)
        batch['items']=[{'resourceId':first['id'],'quantity':1}]
        self.ok(self.owner.post('/api/loan-application-batches',json=batch),422)

"""既有业务回归使用带凭证的归还申请及审批流程。"""
import base64


def return_loan(client, loanId, reviewer=None):
    response = client.post('/api/loan-return-submissions', json={
        'loanIds': [loanId], 'note': '测试整单归还',
        'attachments': [{'name': '归还凭证.txt', 'base64': base64.b64encode('已核对归还数量'.encode()).decode()}],
    })
    if response.status_code != 200:
        return response
    submissionId = response.json()['data']['id']
    rows = client.get('/api/loan-returns').json()['data']
    ids = [item['id'] for item in rows if item['submission_id'] == submissionId]
    return (reviewer or client).post('/api/loan-return-review-batches', json={'returnIds': ids, 'status': 'approved'})

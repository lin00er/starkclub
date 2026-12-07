"""招新只读查询；调用方先完成鉴权，只传入已授权的报名编号。"""


def department_choices(db, applicationIds):
    """批量读取意向部门，保留报名时的选择顺序，不额外读取报名资料。"""
    ids = list(dict.fromkeys(applicationIds))
    result = {itemId: [] for itemId in ids}
    # 分批限制占位符数量，兼容不同SQLite参数上限。
    for offset in range(0, len(ids), 400):
        batch = ids[offset:offset + 400]
        placeholders = ','.join('?' for _ in batch)
        rows = db.execute(
            f'''SELECT c.application_id, d.id, d.name FROM application_departments c
                JOIN departments d ON d.id=c.department_id
                WHERE c.application_id IN ({placeholders}) ORDER BY c.id''', batch,
        )
        for row in rows:
            result[row['application_id']].append({'id': row['id'], 'name': row['name']})
    return result


def with_department_choices(item, choices):
    """兼容历史单部门记录，统一列表与简历会话的部门展示。"""
    selected = choices.get(item['id'], [])
    if not selected and item['department_id'] is not None:
        selected = [{'id': item['department_id'], 'name': item['department_name']}]
    return dict(item) | {
        'department_ids': [choice['id'] for choice in selected],
        'department_names': [choice['name'] for choice in selected],
    }

"""审阅快照仅追加；与当前记录在同一事务内保存，不把历史确认重新用于放行。"""
import json


reviewReasons={'confirmed':'核对后维持建议','supplement':'补充作品或经历','citation':'引用或提取错误',
               'interpretation':'要求理解有误','insufficient':'证据不足，继续核实','other':'其他复核说明'}


def append_snapshot(db,applicationId,departmentId,eventType,actorId,**context):
    row=db.execute('SELECT * FROM resume_screenings WHERE application_id=? AND department_id=?',(applicationId,departmentId)).fetchone()
    if row is None:return
    snapshot={key:row[key] for key in ('material_hash','ai_status','ai_note','human_status','human_note','review_reason','reviewed_by','reviewed_at')}
    snapshot['evidence']=json.loads(row['evidence_json'])
    snapshot.update(context)
    # 历史旧记录没有原要求/原件快照，不借用当前材料冒充当时资料。
    db.execute('''INSERT OR IGNORE INTO resume_screening_history
        (application_id,department_id,revision,event_type,actor_id,snapshot_json) VALUES(?,?,?,?,?,?)''',
        (applicationId,departmentId,row['revision'],eventType,actorId,json.dumps(snapshot,ensure_ascii=False)))


def preserve_previous(db,applicationId,departmentId):
    append_snapshot(db,applicationId,departmentId,'legacy',None,warning='旧记录迁移快照；当时的部门要求与完整材料未留存')

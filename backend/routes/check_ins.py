"""签到管理的时间、WGS84地点范围和二维码权限。"""
import math
from typing import Literal
from fastapi import APIRouter, Request
from pydantic import BaseModel, Field
from .admin import Database, success, failure
from .membership import admin
from ..services.member_invitations import write_transaction

router = APIRouter(prefix='/api')


def can_manage_check_in(db, actor, activity):
    from ..services.permissions import department_scope_allows
    if not department_scope_allows(actor,activity['department_id']):return False
    own = db.execute('SELECT department_id FROM members WHERE id=?', (actor['id'],)).fetchone()[0]
    return actor['role'] == 'president' or actor['id'] == activity['organizer_id'] or (actor['role'] == 'department_admin' and own is not None and own == activity['department_id'])


def distance_meters(lat1, lon1, lat2, lon2):
    lat1,lat2=math.radians(lat1),math.radians(lat2)
    delta=math.radians(lon2-lon1)
    value=math.sin((lat2-lat1)/2)**2+math.cos(lat1)*math.cos(lat2)*math.sin(delta/2)**2
    return 6371000*2*math.asin(math.sqrt(min(1,max(0,value))))


class CheckInSettings(BaseModel):
    startAt: int = Field(gt=0)
    endAt: int = Field(gt=0)
    latitude: float = Field(ge=-90, le=90, allow_inf_nan=False)
    longitude: float = Field(ge=-180, le=180, allow_inf_nan=False)
    radiusMeters: int = Field(default=500, ge=30, le=5000)
    placeName: str = Field(min_length=1, max_length=200)
    coordinateSystem:Literal['wgs84','gcj02']='wgs84'


@router.get('/check-in-management')
def list_check_in_management(request: Request, db: Database):
    actor,error=admin(request,db)
    if error is not None:return error
    rows=db.execute("""SELECT a.*,s.latitude,s.longitude,s.radius_meters,s.place_name,
        (SELECT COUNT(*) FROM attendance WHERE activity_id=a.id) AS attendance_count
        FROM activities a LEFT JOIN activity_check_in_settings s ON s.id=a.id WHERE a.deleted_at IS NULL ORDER BY a.start_at DESC""")
    return success([{key:row[key] for key in row.keys() if key!='check_in_hash'} for row in rows if can_manage_check_in(db,actor,row)])


@router.put('/activities/{activityId}/check-in-settings')
def save_check_in_settings(activityId: int, body: CheckInSettings, request: Request, db: Database):
    if not 0 < body.endAt-body.startAt <= 7*86400 or not body.placeName.strip():
        return failure(422,'签到时间范围须在7天以内，且地点不能为空')
    with write_transaction(db):
        actor,error=admin(request,db)
        if error is not None:return error
        row=db.execute('SELECT * FROM activities WHERE id=?',(activityId,)).fetchone()
        if row is None or row['deleted_at'] or not can_manage_check_in(db,actor,row):return failure(403,'无权设置此活动签到')
        if row['status']!='approved':return failure(409,'活动批准后方可设置签到')
        db.execute('UPDATE activities SET check_in_start=?,check_in_end=?,check_in_hash=NULL,update_time=CURRENT_TIMESTAMP WHERE id=?',(body.startAt,body.endAt,activityId))
        latitude,longitude=body.latitude,body.longitude
        if body.coordinateSystem=='gcj02':
            from .maps import gcj02_to_wgs84
            latitude,longitude=gcj02_to_wgs84(latitude,longitude)
        db.execute("""INSERT INTO activity_check_in_settings(id,latitude,longitude,radius_meters,place_name) VALUES(?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET latitude=excluded.latitude,longitude=excluded.longitude,
            radius_meters=excluded.radius_meters,place_name=excluded.place_name,update_time=CURRENT_TIMESTAMP""",
            (activityId,latitude,longitude,body.radiusMeters,body.placeName.strip()))
    return success({'message':'签到设置已保存，旧签到码失效，请重新生成'})

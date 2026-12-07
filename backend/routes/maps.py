"""高德JS与Web服务配置；签名密钥保留服务器，代理只请求固定高德主机。"""
import json,re,math
from urllib.parse import urlencode
from urllib.request import Request as HttpRequest,build_opener,HTTPRedirectHandler
from fastapi import APIRouter,Request
from fastapi.responses import Response
from pydantic import BaseModel,Field
from .admin import Database,success,failure
from .membership import admin
from ..services.knowledge import secret_cipher
from ..services.member_invitations import write_transaction

router=APIRouter(prefix='/api')


class MapSettings(BaseModel):
    webKey:str=Field(min_length=10,max_length=200)
    serviceKey:str=Field(default='',max_length=200)
    securityCode:str=Field(default='',max_length=200)


@router.get('/map-settings')
def get_map_settings(request:Request,db:Database):
    _,error=admin(request,db,president=True)
    if error is not None:return error
    row=db.execute('SELECT * FROM map_settings WHERE id=1').fetchone()
    return success({'webKey':row['web_key'] if row else '', 'hasServiceKey':bool(row and row['service_key']),'hasSecurityCode':bool(row and row['security_code'])})


@router.put('/map-settings')
def save_map_settings(body:MapSettings,request:Request,db:Database):
    if not re.fullmatch(r'[a-zA-Z0-9_-]+',body.webKey):return failure(422,'JS API Key格式不正确')
    with write_transaction(db):
        _,error=admin(request,db,president=True)
        if error is not None:return error
        row=db.execute('SELECT * FROM map_settings WHERE id=1').fetchone()
        def secret(value,column):return secret_cipher().encrypt(value.strip().encode()).decode() if value.strip() else row[column] if row else ''
        service=secret(body.serviceKey,'service_key');security=secret(body.securityCode,'security_code')
        if not service or not security:return failure(422,'首次配置请填写Web服务Key和JS API安全密钥')
        db.execute("""INSERT INTO map_settings(id,web_key,service_key,security_code) VALUES(1,?,?,?)
            ON CONFLICT(id) DO UPDATE SET web_key=excluded.web_key,service_key=excluded.service_key,security_code=excluded.security_code,update_time=CURRENT_TIMESTAMP""",(body.webKey,service,security))
    return success()


@router.get('/map-config')
def map_config(request:Request,db:Database):
    _,error=admin(request,db)
    if error is not None:return error
    row=db.execute('SELECT web_key FROM map_settings WHERE id=1').fetchone()
    return success({'webKey':row['web_key'] if row else '', 'configured':row is not None})


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None


@router.get('/amap-proxy/{path:path}')
def amap_proxy(path:str,request:Request,db:Database):
    _,error=admin(request,db)
    if error is not None:return error
    if not re.fullmatch(r'(?:v3|v4)/[a-zA-Z0-9/_-]+',path) or '..' in path or len(str(request.url.query))>4000:
        return failure(422,'不支持的地图资源')
    row=db.execute('SELECT * FROM map_settings WHERE id=1').fetchone()
    if row is None:return failure(409,'高德地图尚未配置')
    params=dict(request.query_params);params['jscode']=secret_cipher().decrypt(row['security_code'].encode()).decode()
    # JS服务以登记的浏览器Key鉴权，客户端不能转交任意Key。
    params['key']=row['web_key']
    try:
        with build_opener(NoRedirect()).open(HttpRequest('https://restapi.amap.com/'+path+'?'+urlencode(params)),timeout=10) as response:
            content=response.read(5*1024*1024+1);contentType=response.headers.get('Content-Type','application/octet-stream')
        if len(content)>5*1024*1024:return failure(502,'地图资源过大')
        return Response(content,media_type=contentType.split(';')[0],headers={'Cache-Control':'private, max-age=300','X-Content-Type-Options':'nosniff'})
    except Exception:return failure(502,'高德地图服务暂时不可用，请检查Key、白名单及配额')


@router.get('/map-geocodes')
def geocode(address:str,request:Request,db:Database):
    _,error=admin(request,db)
    if error is not None:return error
    if not address.strip() or len(address)>200:return failure(422,'请填写200字以内的地址')
    row=db.execute('SELECT service_key FROM map_settings WHERE id=1').fetchone()
    if row is None:return failure(409,'请社长先配置高德地图')
    key=secret_cipher().decrypt(row['service_key'].encode()).decode()
    try:
        with build_opener(NoRedirect()).open('https://restapi.amap.com/v3/geocode/geo?'+urlencode({'key':key,'address':address}),timeout=10) as response:
            result=json.loads(response.read(1024*1024))
        if result.get('status')!='1':return failure(502,'地址查询失败，请检查Web服务Key和配额')
        return success([{'name':item.get('formatted_address',''),'location':item.get('location','')} for item in result.get('geocodes',[])[:10]])
    except Exception:return failure(502,'地址查询暂时不可用')


def gcj02_to_wgs84(latitude,longitude):
    """高德坐标选点转为WGS84，供小程序WGS84定位使用；迭代反算误差小于数米。"""
    if not 72.004<=longitude<=137.8347 or not .8293<=latitude<=55.8271:return latitude,longitude
    def forward(lat,lng):
        x,y=lng-105,lat-35
        a=-100+2*x+3*y+.2*y*y+.1*x*y+.2*math.sqrt(abs(x))
        a+=(20*math.sin(6*x*math.pi)+20*math.sin(2*x*math.pi))*2/3
        a+=(20*math.sin(y*math.pi)+40*math.sin(y/3*math.pi))*2/3
        a+=(160*math.sin(y/12*math.pi)+320*math.sin(y*math.pi/30))*2/3
        b=300+x+2*y+.1*x*x+.1*x*y+.1*math.sqrt(abs(x))
        b+=(20*math.sin(6*x*math.pi)+20*math.sin(2*x*math.pi))*2/3
        b+=(20*math.sin(x*math.pi)+40*math.sin(x/3*math.pi))*2/3
        b+=(150*math.sin(x/12*math.pi)+300*math.sin(x/30*math.pi))*2/3
        rad=lat/180*math.pi;magic=1-.00669342162296594323*math.sin(rad)**2
        dlat=a*180/((6378245*(1-.00669342162296594323))/(magic*math.sqrt(magic))*math.pi)
        dlng=b*180/(6378245/math.sqrt(magic)*math.cos(rad)*math.pi)
        return lat+dlat,lng+dlng
    lat,lng=latitude,longitude
    for _ in range(5):
        convertedLat,convertedLng=forward(lat,lng);lat-=convertedLat-latitude;lng-=convertedLng-longitude
    return lat,lng

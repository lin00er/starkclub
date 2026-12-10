import {clubApiUrl} from '../club-scope.js'
import{h,ref,onMounted,onUnmounted,watch}from'vue'
import{api}from'../api/index.js'

let loading
async function loadMap(key){
  if(window.AMap)return window.AMap
  if(!loading)loading=new Promise((resolve,reject)=>{
    window._AMapSecurityConfig={serviceHost:window.location.origin+clubApiUrl('/api/amap-proxy')}
    const script=document.createElement('script');script.src='https://webapi.amap.com/maps?v=2.0&key='+encodeURIComponent(key)
    script.onload=()=>window.AMap?resolve(window.AMap):reject(new Error('地图加载失败，请检查安全配置'))
    script.onerror=()=>reject(new Error('无法加载高德地图，请检查网络及域名白名单'))
    document.head.appendChild(script)
  }).catch(error=>{loading=null;throw error})
  return loading
}
export default{
  props:{latitude:[Number,String],longitude:[Number,String],coordinateSystem:String,radiusMeters:[Number,String],disabled:Boolean},
  emits:['select'],
  setup(props,{emit}){
    const element=ref(null),error=ref(''),query=ref(''),matches=ref([]),configured=ref(false)
    let map,marker,circle,disposed=false,pointVersion=0
    const locating=ref(false),selectedPoint=ref(null)
    async function initialize(){
      try{
        const config=await api('/map-config')
        if(!config.configured){error.value='请社长先在“设置→地图配置”填写高德Key后在地图选点。';return}
        configured.value=true
        const AMap=await loadMap(config.webKey)
        if(disposed)return
        map=new AMap.Map(element.value,{zoom:14,center:[116.397428,39.90923]})
        map.on('click',event=>choose(event.lnglat.getLng(),event.lnglat.getLat()))
        syncPoint()
      }catch(failure){error.value=failure.message}
    }
    function mark(longitude,latitude){
      if(!map||disposed)return
      if(marker)map.remove(marker)
      marker=new window.AMap.Marker({position:[longitude,latitude]});map.add(marker);map.setCenter([longitude,latitude])
      if(circle)map.remove(circle)
      circle=new window.AMap.Circle({center:[longitude,latitude],radius:Number(props.radiusMeters)||500,strokeColor:'#6651c7',strokeWeight:2,fillColor:'#6651c7',fillOpacity:.12});map.add(circle)
      selectedPoint.value={longitude,latitude}
    }
    function choose(longitude,latitude,name){
      if(!map||disposed||props.disabled)return
      ++pointVersion
      mark(longitude,latitude)
      emit('select',{longitude,latitude,coordinateSystem:'gcj02',placeName:name||query.value||'地图选点'})
    }
    function syncPoint(){
      const version=++pointVersion
      if(!map||props.latitude===''||props.longitude===''||props.latitude==null||props.longitude==null)return
      const lat=Number(props.latitude),lng=Number(props.longitude)
      if(!Number.isFinite(lat)||!Number.isFinite(lng))return
      if(props.coordinateSystem==='gcj02')mark(lng,lat)
      else window.AMap.convertFrom([lng,lat],'gps',(status,result)=>{if(!disposed&&version===pointVersion&&status==='complete'&&result.locations?.length)mark(result.locations[0].getLng(),result.locations[0].getLat())})
    }
    watch(()=>[props.latitude,props.longitude,props.coordinateSystem,props.radiusMeters],syncPoint)
    async function locate(){
      if(!map||locating.value||props.disabled)return
      const version=pointVersion
      locating.value=true;error.value=''
      try{
        await new Promise((resolve,reject)=>window.AMap.plugin('AMap.Geolocation',()=>{
          if(disposed){reject(new Error('地图已关闭'));return}
          const geolocation=new window.AMap.Geolocation({enableHighAccuracy:true,timeout:15000,convert:true,showButton:false,showMarker:false,showCircle:false})
          geolocation.getCurrentPosition((status,result)=>{if(status!=='complete'||!result.position){reject(new Error('定位失败，请允许定位并检查浏览器HTTPS环境，也可搜索地址后选点'));return}
            if(!disposed&&version===pointVersion)choose(result.position.getLng(),result.position.getLat(),result.formattedAddress||'当前位置')
            resolve()})
        }))
      }catch(failure){error.value=failure.message}finally{locating.value=false}
    }
    onMounted(initialize);onUnmounted(()=>{disposed=true;map?.destroy()})
    return()=>h('section',{class:'amap-picker'},[
      h('div',{class:'document-actions'},[h('input',{type:'search',value:query.value,placeholder:'搜索签到地址，例如学校名与教学楼',onInput:event=>{query.value=event.target.value}}),
        h('button',{type:'button',disabled:props.disabled||!configured.value||!query.value.trim(),onClick:async()=>{
          error.value='';try{matches.value=await api('/map-geocodes?address='+encodeURIComponent(query.value));if(!matches.value.length)error.value='未找到地址，请换更完整的名称'}catch(failure){error.value=failure.message}
        }},'搜索地址'),h('button',{type:'button',disabled:props.disabled||!configured.value||locating.value,onClick:locate},locating.value?'定位中…':'定位到我的位置')]),
      ...matches.value.map(item=>h('button',{type:'button',disabled:props.disabled,onClick:()=>{const [longitude,latitude]=item.location.split(',').map(Number);choose(longitude,latitude,item.name)}},item.name)),
      error.value?h('p',{role:'alert'},error.value):null,
      h('div',{ref:element,class:'amap-canvas','aria-label':'高德地图选点区'}),
      selectedPoint.value?h('p',{class:'map-coordinate'},'已选择签到地点 · 签到范围 '+(Number(props.radiusMeters)||500)+' 米'):null,
      h('small','点击地图选择签到地点，也可搜索地址或定位到当前位置。选择后保存签到设置。'),
    ])
  }
}

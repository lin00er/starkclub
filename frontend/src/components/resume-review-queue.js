// 逐份请求使成功结果立即保存；停止仅影响后续人选，不声称撤回已发送的模型请求。
export async function runResumeQueue(items,{review,stopped=()=>false,onChange=()=>{},now=()=>Date.now()}={}){
  const records=items.map(item=>({...item,state:'queued',elapsedMs:0,error:''}))
  const publish=()=>onChange(records.map(item=>({...item})))
  publish()
  let unauthorized=false
  for(const item of records){
    if(stopped()||unauthorized){item.state='stopped';publish();continue}
    item.state='running';const started=now();publish()
    try{await review(item.id);item.state='saved'}
    catch(failure){item.state='failed';item.error=failure.message||'审阅失败，请重试';unauthorized=[401,403].includes(failure.status)}
    finally{item.elapsedMs=Math.max(0,now()-started);publish()}
  }
  return records
}

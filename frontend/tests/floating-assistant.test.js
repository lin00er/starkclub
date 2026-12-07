import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createSSRApp,h,reactive} from 'vue'
import {renderToString} from '@vue/server-renderer'
import Launcher,{launcherPosition} from '../src/components/floating-assistant-launcher.js'

test('右下角入口框拖动后不会误开对话，普通点击仍可展开',async()=>{
  let render,activated=0,captured
  const props=reactive({position:null,open:false})
  await renderToString(createSSRApp({setup(){render=Launcher.setup(props,{emit:(event,value)=>{if(event==='activate')activated++;else props.position=value},expose(){}});return render}}))
  const down=(x,y)=>render().props.onPointerdown({button:0,pointerId:1,clientX:x,clientY:y,currentTarget:{setPointerCapture:id=>{captured=id}}})
  const move=(x,y)=>render().props.onPointermove({pointerId:1,clientX:x,clientY:y,preventDefault(){}})
  const click=()=>render().props.onClick({detail:1,preventDefault(){},stopPropagation(){}})
  down(1220,650);move(800,300);render().props.onPointerup({pointerId:1,preventDefault(){}});click()
  assert.equal(captured,1);assert.equal(activated,0);assert.deepEqual(props.position,{x:768,y:262})
  down(800,300);move(802,301);render().props.onPointerup({pointerId:1});click();assert.equal(activated,1)
  down(800,300);render().props.onPointercancel({pointerId:1,preventDefault(){}});move(20,20);click()
  assert.equal(activated,1);assert.deepEqual(props.position,{x:768,y:262})
})

test('入口框不超出视口，键盘移动不触发展开',async()=>{
  assert.deepEqual(launcherPosition(null,{width:1280,height:720},{width:68,height:84}),{x:1188,y:612})
  assert.deepEqual(launcherPosition({x:-30,y:9999},{width:640,height:480},{width:68,height:84}),{x:0,y:396})
  let render,activated=0
  const props=reactive({position:{x:100,y:100},open:false})
  await renderToString(createSSRApp({setup(){render=Launcher.setup(props,{emit:(event,value)=>{if(event==='activate')activated++;else props.position=value},expose(){}});return render}}))
  render().props.onKeydown({key:'ArrowLeft',shiftKey:true,preventDefault(){}})
  assert.deepEqual(props.position,{x:50,y:100});assert.equal(activated,0)
  render().props.onClick({detail:0});assert.equal(activated,1)
})

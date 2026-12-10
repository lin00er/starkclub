import {h} from 'vue'
import {useRoute,useRouter} from 'vue-router'

// 清除当前页的记录定位，不切换功能页或工作区标签。
export default{
  props:{label:String},
  setup(props){
    const route=useRoute(),router=useRouter()
    return()=>h('button',{type:'button',onClick:()=>router.replace({name:route.name,query:{}})},props.label)
  },
}

import { h, ref, watch } from 'vue'
import { useRoute,useRouter } from 'vue-router'
import Inventory from './inventory.js'
import Returns from './loan-returns.js'
import Disposals from './disposal-requests.js'
import{hasFeature}from'../components/feature-access.js'

export default {
  props: { account: Object },
  setup(props) {
    const options=[['loan','借用申请','loans.review'],['return','归还申请','returns.review'],['disposal','废弃申请','disposals.review']].filter(([, ,code])=>hasFeature(props.account,code,code!=='disposals.review'||props.account.specialty==='assets'||props.account.role==='president'))
    const route = useRoute(), router=useRouter(), kind = ref(options.some(([key])=>key===route.query.kind)?route.query.kind:options[0]?.[0])
    watch(()=>route.query.kind,value=>{kind.value=options.some(([key])=>key===value)?value:options[0]?.[0]})
    return () => h('section', { class: 'compact-dashboard compact-approvals' }, [
      h('nav', { class: 'approval-tabs', 'aria-label': '申请审批类型' }, options.map(([value,label]) =>
        h('button', { type: 'button', 'aria-pressed': kind.value === value, onClick: () => router.replace({name:'inventory-approvals',query:{kind:value}}) }, label))),
      kind.value==='disposal'?h(Disposals,{reviewing:true,account:props.account}):kind.value?h(kind.value === 'loan' ? Inventory : Returns, { key: kind.value, mode: kind.value === 'loan' ? 'loan-approvals' : 'loan-return-approvals', account: props.account }):h('p','当前没有可审批的功能权限。'),
    ])
  },
}

import {h} from 'vue'

// 各上传页共用原生文件控件，保留键盘、必填校验与表单提交能力。
export function filePicker({title='选择文件',label=title,accept,limit,disabled=false,onChange}){
  return h('label',{class:'upload-file-picker'},[
    h('span',{class:'upload-file-symbol','aria-hidden':'true'},'↑'),
    h('strong',title),h('span',limit),
    h('input',{type:'file',name:'file',required:true,accept,disabled,'aria-label':label,onChange}),
  ])
}

export function hasFeature(account, code, fallback = false) {
  return account?.role === 'president' || (account?.permissions != null ? Boolean(account.permissions[code]) : fallback)
}

export const pageCapabilities={
  departments:'departments.manage',members:'members.read','member-attendance':'checkins.manage','member-add':'members.manage','member-accounts':'members.accounts','member-delete':'members.delete',
  recruitment:'recruitment.manage','recruitment-review':'recruitment.manage','recruitment-interviews':'recruitment.manage','recruitment-todos':'recruitment.manage','recruitment-settings':'recruitment.site',
  activities:'activities.read','activity-details':'activities.read','activity-create':'activities.manage','check-in-management':'checkins.manage',
  'activity-plan-upload':'plans.upload','activity-plan-review':'plans.read','task-assign':'tasks.assign',tasks:'tasks.read',
  documents:'documents.read','document-upload':'documents.upload','document-uploads':'documents.upload','document-approvals':'documents.review','document-delete':'documents.delete',
  inventory:'inventory.read','inventory-import':'inventory.manage',loans:'loans.read','loan-request':'loans.apply','loan-returns':'returns.apply','loan-return-history':'loans.read','inventory-disposal':'disposals.apply',
  'knowledge-assistant':'assistant.use','model-settings':'models.manage','reimbursement-request':'expenses.apply','reimbursement-review':'expenses.review','reimbursement-payment':'expenses.review','reimbursement-history':'expenses.read',
}

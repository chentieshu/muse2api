const memberStates = {pending:'待审批',approved:'已批准',rejected:'已拒绝',disabled:'已停用'};
const memberActions = {approve:'批准',reject:'拒绝',disable:'停用',restore:'恢复',access:'保存权限',revoke:'强制退出',reset:'重置密码'};
let members = [];
async function loadUsers() {
  try {
    const {users,usage,audit} = await api('/admin/users');
    members = users;
    const totals = kind => {
      const u = usage.find(r=>r.kind===kind);
      return u ? u.completed+' / '+u.total : '0 / 0';
    };
    const cards = [
      ['待审批',users.filter(u=>u.status==='pending').length],
      ['已批准',users.filter(u=>u.status==='approved').length],
      ['图片 · 成功 / 提交',totals('image')],['视频 · 成功 / 提交',totals('video')]
    ];
    $('memberStats').innerHTML = cards.map(([label,count])=>'<div>'+label+'<b>'+count+'</b></div>').join('');
    $('auditRows').innerHTML = audit.map(a=>{
      const [action,...parts]=a.action.split(' ');
      const what = [memberActions[action] || action,...parts].join(' ');
      return '<tr><td>'+esc(new Date(a.created*1000).toLocaleString())+'</td><td>'+esc(a.actor)+
        '</td><td>'+esc(what)+'</td><td>'+esc(a.subject)+'</td></tr>';
    }).join('');
    showMembers();
  } catch(e) { toast(e.message,'bad'); }
}
function showMembers() {
  const search = $('userSearch').value.trim().toLowerCase();
  const status = $('userFilter').value;
  const rows = members.filter(u=>u.name.includes(search) && (!status || u.status===status));
  $('memberRows').innerHTML = rows.map(u=>{
    const owner = u.role==='owner';
    const actions = owner ? [] : ({
      pending:['approve','reject'],approved:['access','reset','revoke','disable'],
      disabled:['restore'], rejected:['approve']
    })[u.status];
    const opt = (key,label)=>'<label><input type="checkbox" name="'+key+'" '+(u[key]?'checked ':'')+
      (owner?'disabled':'')+'>'+label+'</label>';
    const buttons = actions.map(k=>'<button type="button" data-action="'+k+'" class="mini '+
      (['reject','disable'].includes(k)?'danger':k==='approve'?'':'ghost')+'">'+memberActions[k]+'</button>').join('');
    return '<tr data-uid="'+esc(u.id)+'"><td data-no-i18n>'+esc(u.name)+'</td><td>'+
      (owner?'总管理员':memberStates[u.status])+'</td><td>'+opt('image','图片')+opt('video','视频')+
      '</td><td>'+[u.total,u.completed,u.failed].join(' / ')+'</td><td>'+buttons+'</td></tr>';
  }).join('') || '<tr><td colspan="5">没有匹配的用户</td></tr>';
}
async function manageUser(id, data) {
  try {
    await api('/admin/users/'+encodeURIComponent(id),{method:'POST',body:JSON.stringify(data)});
    toast('已更新','ok');
  } catch(e) { toast(e.message,'bad'); }
  await loadUsers();
}
$('userSearch').oninput = showMembers;
$('userFilter').onchange = showMembers;
$('memberRows').onclick = async e=>{
  const button = e.target.closest('button[data-action]');
  if (!button) return;
  const row = button.closest('tr'), action = button.dataset.action;
  const id = row.dataset.uid;
  const user = members.find(u=>u.id===id);
  if (!user || user.role==='owner') return;
  if (action==='reset') {
    $('resetForm').reset();
    $('resetForm').dataset.uid=id;
    $('resetForm').querySelector('h3').textContent='重置 '+user.name+' 的密码';
    $('resetUser').showModal();
    return;
  }
  if (['revoke','reject','disable'].includes(action) && !confirm(memberActions[action]+' '+user.name+'？')) return;
  button.disabled = true;
  await manageUser(id,{action,image:row.querySelector('[name=image]').checked,video:row.querySelector('[name=video]').checked});
};
$('resetForm').onsubmit = e=>{
  e.preventDefault();
  const form = e.target;
  const data = {action:'reset',password:form.elements.password.value};
  form.reset();
  $('resetUser').close();
  manageUser(form.dataset.uid,data);
};

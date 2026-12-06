const {test}=require('node:test'),a=require('node:assert/strict'),{dispatch:d,newClient}=require('./preview.cjs');
function login(account){
  const c = newClient();
  let phone, last4, adminPassword;
  if (account === 'demo-member') {
    phone = '0501111111'; last4 = '1111';
  } else if (account === 'demo-admin') {
    phone = '0502222222'; last4 = '2222'; adminPassword = 'admin-secret-pass';
  } else {
    throw Error('UNKNOWN_ACCOUNT');
  }
  const req = d('requestLogin', { phone, last4 }, c);
  d('login', { token: req.token, adminPassword }, c);
  return c;
}
function register(name,c){const r=d('selfRegister',{name},c);d('login',{token:r.token},c);return r.owner}
test('guest and member cannot access admin actions',()=>{for(const c of [newClient(),login('demo-member')]){a.throws(()=>d('adminList',{},c),/DENIED/);a.throws(()=>d('adminRegister',{owner:'x'},c),/DENIED/)}});
test('admin can register and transfer',()=>{const c=login('demo-admin'),m=login('demo-member'),itemId=d('catalog')[0].itemId,owner='managed-test';a.equal(d('adminRegister',{owner,profile:{name:'דוגמה',phone:'0000000000',last4:'0000',email:null}},c).managedOnly,true);a.equal(d('adminCommit',{owner,itemId,requestedCycle:1,idempotencyKey:'demo-admin'},c).success,true);d('adminProgress',{owner,itemId,cycle:1,revision:0,from:1,to:1,marked:true},c);d('adminTransfer',{owner,itemId,cycle:1,revision:1,target:'demo-member',keep:true},c);a.deepEqual(d('list',{},m)[0].progress,[1])});
test('one-time link cannot be replayed',()=>{const c=newClient(),r=d('selfRegister',{name:'א'},c);a.throws(()=>d('list',{},c),/DENIED/);d('login',{token:r.token},c);a.throws(()=>d('login',{token:r.token},newClient()),/INVALID_LINK/)});
test('logout revokes session',()=>{const c=login('demo-admin'),old={...c};d('logout',{},c);a.throws(()=>d('adminList',{},old),/DENIED/);a.throws(()=>d('list',{},c),/DENIED/)});
test('separate accounts and forged owner rejected',()=>{const x=newClient(),y=newClient();register('א',x);const v=register('ב',y);const item=d('catalog')[0];d('create',{itemId:item.itemId,requestedCycle:item.cycle,idempotencyKey:'isolated'},x);a.equal(d('list',{},x).length,1);a.equal(d('list',{owner:x.owner},y).length,0);a.equal(y.owner,v)});
test('blank name rejected',()=>a.throws(()=>d('selfRegister',{name:' '},newClient()),/INVALID_PROFILE/));
test('manager can allocate and update a managed account; member cannot',()=>{const c=login('demo-admin'),m=login('demo-member'),owner='managed-v7',item=d('catalog')[1];d('adminRegister',{owner,profile:{name:'דוגמה',phone:'0000000000',last4:'0000',email:null}},c);const q={owner,itemId:item.itemId,requestedCycle:item.cycle,idempotencyKey:'v7'};a.throws(()=>d('adminCommit',q,m),/DENIED/);a.equal(d('adminCommit',q,c).success,true);const update={owner,itemId:item.itemId,cycle:item.cycle,revision:0,from:1,to:1,marked:true};a.throws(()=>d('adminProgress',update,m),/DENIED/);a.deepEqual(d('adminProgress',update,c).progress,[1]);a.throws(()=>d('adminProgress',update,c),/REVISION_CONFLICT/)});
test('status does not trust forged or revoked client identity',()=>{const forged={owner:'demo-admin',session:null};a.deepEqual(d('status',{},forged),{owner:null,admin:false});const c=login('demo-admin'),old={...c};d('logout',{},c);a.deepEqual(d('status',{},old),{owner:null,admin:false});});

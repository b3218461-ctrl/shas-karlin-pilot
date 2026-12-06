const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {dispatch,newClient}=require(path.resolve(process.env.SHAS_ROOT||process.cwd(),'preview.cjs'));
const api=(action,input={},client=newClient())=>dispatch(action,{...input,isHttp:true},client);
test('Public API must never expose a test mailbox or login secret',()=>{const r=api('requestLogin',{phone:'0501111111',last4:'1111'});assert.equal(r.token,undefined);assert.equal(r.mailPreview,undefined);assert.throws(()=>api('getTestMailbox',{email:'member@example.invalid'}),/DENIED|UNKNOWN_ACTION|FORBIDDEN/);});
test('Public registration rejects one-character name',()=>{assert.throws(()=>api('selfRegister',{name:'א',phone:'0507654321',last4:'4321',email:'synthetic@example.invalid',communityId:'demo'}),/INVALID_PROFILE|INVALID_NAME/);});
test('Public registration rejects missing required fields',()=>{assert.throws(()=>api('selfRegister',{name:'Synthetic User'}),/INVALID|REQUIRED/);});
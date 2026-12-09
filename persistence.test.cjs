const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync}=require('node:child_process');
test('server adapter persists synthetic commitments across process restart',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shas-demo-'));
  try{
    const env={...process.env,ENABLE_DEMO_ACCOUNTS:true,SHAS_DEMO_CHECKPOINT:path.join(dir,'state.json')};
    const run=code=>JSON.parse(execFileSync(process.execPath,['-e',`const {dispatch:d,newClient}=require('./preview.cjs');const c=newClient();const req=d('requestLogin',{phone:'0501111111',last4:'1111'},c);d('login',{token:req.token},c);${code}`],{cwd:__dirname,env,encoding:'utf8'}));
    assert.equal(run(`const i=d('catalog')[0];console.log(JSON.stringify(d('create',{itemId:i.itemId,requestedCycle:i.cycle,idempotencyKey:'persist'},c).success))`),true);
    assert.equal(run(`console.log(JSON.stringify(d('list',{},c).length))`),1)
  }finally{
    fs.rmSync(dir,{recursive:true,force:true})
  }
});

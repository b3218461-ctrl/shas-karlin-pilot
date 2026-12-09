const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync}=require('node:child_process');
test('synthetic registration creates Hebrew mail and restores member access after restart',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shas-mail-'));
  try{
    const env={...process.env,ENABLE_DEMO_ACCOUNTS:true,SHAS_DEMO_CHECKPOINT:path.join(dir,'state.json')};
    const run=code=>JSON.parse(execFileSync(process.execPath,['-e',`const {dispatch:d,newClient}=require('./preview.cjs');const c=newClient();${code}`],{cwd:__dirname,env,encoding:'utf8'}));
    const r=run(`const r=d('selfRegister',{name:'דוגמה',phone:'0540001122',last4:'1234'},c);d('login',{token:r.token},c);const i=d('catalog')[0];d('create',{itemId:i.itemId,requestedCycle:i.cycle,idempotencyKey:'restore'},c);console.log(JSON.stringify(r))`);
    a.match(r.mailPreview,/#login=/);
    const rows=run(`const req=d('requestLogin',{phone:'0540001122',last4:'1234'},c);d('login',{token:req.token},c);console.log(JSON.stringify(d('list',{},c)))`);
    a.equal(rows.length,1);
  }finally{
    fs.rmSync(dir,{recursive:true,force:true})
  }
});

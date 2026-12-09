const test=require('node:test'),assert=require('node:assert/strict');const catalog=require('./catalog.cjs'),{dispatch}=require('./preview.cjs');
test('catalog has 46 distinct entries and 2963 learning units',()=>{assert.equal(catalog.length,46);assert.equal(new Set(catalog.map(x=>x[0])).size,46);assert.equal(catalog.reduce((s,x)=>s+x[1],0),2963)});
test('all catalog entries available through service',()=>{const rows=dispatch('catalog');assert.equal(rows.length,46);assert.ok(rows.every(x=>x.cycle===1&&x.units>0));assert.equal(dispatch('stats').itemCount,46)});

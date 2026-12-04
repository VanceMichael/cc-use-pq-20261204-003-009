import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectionServer } from './server.js';

const minute=Date.parse('2026-12-15T01:00:00Z')/60000;
let now=minute;
const folder=await mkdtemp(join(tmpdir(),'stone-desk-'));
const server=inspectionServer(join(folder,'desk.sqlite3'),{now:()=>now});
const picture=(id:string)=>({id,digest:createHash('sha256').update(id).digest('hex'),caption:'合成角度 '+id});
const checks=['identity','material','weight','appearance'];
const roles={desk:'desk1',merchant:'stone-shop',lab:'independent',carrier:'receiver'};
try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const address=server.address();
    assert.ok(address&&typeof address!=='string');
    const origin='http://127.0.0.1:'+address.port;
    let serial=0;
    const request=async (path:string,data?:unknown,role:keyof typeof roles='desk')=>{
        const r=await fetch(origin+path,{method:data===undefined?'GET':'POST',
            body:data===undefined?undefined:JSON.stringify(data),
            headers:{'content-type':'application/json','x-inspection-user':roles[role],
                'x-inspection-role':role,'idempotency-key':'demo-'+ ++serial}});
        const answer=await r.json();
        assert.equal(r.status,200,JSON.stringify(answer));
        return answer.result;
    };
    await request('/merchants',{id:'stone-shop',allowed:['jade'],name:'示例玉石商家'});
    await request('/policies',{id:'p1',required:checks,toleranceMg:20,deadlineMinutes:90,evidencePerFinding:1});
    await request('/labs',{id:'independent',group:'lab-group',checks,materials:['jade'],limit:4,
        windows:[{start:minute,end:minute+480}]});
    const item={id:'pendent',label:'tag',material:'jade',appearance:'浅色椭圆饰品',weightMg:6700};
    await request('/orders',{id:'sale',destination:'buyer',policy:'p1',items:[item]},'merchant');
    await request('/items/pendent/receive',{...item,expected:1,seal:'seal-1',photos:[picture('front'),picture('back')]});
    await request('/items/pendent/assign',{id:'sample',expected:2});
    await request('/assignments/sample/sample',{expected:3,seal:'seal-1',photos:[picture('send')]});
    now+=12;
    const report=await request('/assignments/sample/report',{id:'report',expected:4,seal:'seal-1',
        measuredMg:6704,identifiedMaterial:'jade',
        findings:checks.map(check=>({check,outcome:'pass',result:'人工核对一致',photos:[picture(check)]}))},'lab');
    assert.equal(report.conforms,true);
    await request('/assignments/sample/return',{expected:5,seal:'seal-1',photos:[picture('return')]},'lab');
    const cert=await request('/items/pendent/certificate',{expected:6,report:'report',id:'cert'});
    assert.equal(cert.serial,'seal-1');
    const bill=await request('/waybills',{id:'way',carrier:'receiver',items:[
        {item:'pendent',expected:7,seal:'seal-1',photos:[picture('ship')]},
    ]});
    await request('/waybills/way/accept',{seals:['seal-1']},'carrier');
    await request('/waybills/way/deliver',{id:'proof',recipient:'buyer',seals:['seal-1']},'carrier');
    assert.equal((await request('/desk/orders/sale/status')).complete,true);
    const proof=await request('/waybills/way/proof');
    assert.equal(proof.attention,false);
    const journal=await request('/desk/check-ledger');
    assert.equal(journal.ok,true);
    console.log(JSON.stringify({item:report.item,certificate:cert.id,waybill:bill.id,
        delivery:proof.delivery.id,seals:bill.seals,ledger:journal.version},null,2));
} finally {
    server.closeAllConnections();
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    await rm(folder,{recursive:true,force:true});
}

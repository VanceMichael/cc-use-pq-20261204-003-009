import assert from 'node:assert/strict';
import test from 'node:test';
import { photo,system,today } from './support.js';

test('合格报告须归还原封样，证书不能挪给同订单另一件',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['a','b']);
    await app.receive('a');
    await app.assign('a');
    await app.submit('a');
    const first=await app.report('a');
    assert.equal(first.conforms,true);
    const pre=await app.call('/items/a/certificate',{id:'c',expected:5,report:'report-a'},{expect:409});
    assert.equal(pre.code,'certificate_state');
    const badSeal=await app.call('/assignments/lab-a/return',{seal:'seal-b',expected:5,photos:[photo('wrong')]},
        {role:'lab',expect:409});
    assert.equal(badSeal.code,'seal_mismatch');
    await app.back('a');
    await app.receive('b');
    await app.assign('b');
    await app.submit('b');
    await app.report('b');
    await app.back('b');
    const wrong=await app.call('/items/b/certificate',{id:'copy',expected:6,report:'report-a'},{expect:409});
    assert.equal(wrong.code,'report_binding');
    const a=await app.certify('a');
    const b=await app.certify('b');
    assert.notEqual(a.evidenceDigest,b.evidenceDigest);
    assert.equal(a.serial,'seal-a');
    assert.equal(b.serial,'seal-b');
    assert.equal((await app.query('/certificates/cert-a')).effective,true);
    assert.equal((await app.query('/items/a/evidence')).images.length,8);
    const trimmed=await app.query('/items/a/evidence',{role:'lab'});
    assert.ok(trimmed.images.every((row:{where:{role:string}[]})=>row.where.every(link=>link.role!=='intake')));
});

test('运单全部实物通过出库验证才交接，发生冻结时不能签收',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['a','b']);
    await app.ready('a');
    await app.receive('b');
    const incomplete=await app.call('/waybills',{id:'collect',carrier:'truck',items:[app.piece('a'),app.piece('b',2)]},
        {expect:409});
    assert.equal(incomplete.code,'release_state');
    assert.equal((await app.query('/items/a')).item.custodian,'desk');
    assert.equal((await app.call('/waybills/collect',undefined,{expect:404})).code,'missing_waybill');
    const bill=await app.doIt('/waybills',{id:'collect',carrier:'truck',items:[app.piece('a')]});
    assert.deepEqual(bill.certificates,['cert-a']);
    const read=await app.query('/waybills/collect/proof',{role:'carrier'});
    assert.deepEqual(read.pieces[0].issues,[]);
    const hold=await app.doIt('/items/a/holds',{id:'screen',expected:8,reason:'需再核影像'});
    const refused=await app.call('/waybills/collect/accept',{seals:['seal-a']},{role:'carrier',expect:409});
    assert.equal(refused.code,'active_hold');
    await app.doIt('/holds/screen/resolve',{expected:9,resolution:'重新核过原图'});
    const bad=await app.call('/waybills/collect/accept',{seals:['seal-b']},{role:'carrier',expect:409});
    assert.equal(bad.code,'waybill_seals');
    const accepted=await app.doIt('/waybills/collect/accept',{seals:['seal-a']},{role:'carrier'});
    assert.equal(accepted.acceptedAt,today);
    const recipient=await app.call('/waybills/collect/deliver',{id:'sent',recipient:'another',seals:['seal-a']},
        {role:'carrier',expect:409});
    assert.equal(recipient.code,'wrong_recipient');
    const delivery=await app.doIt('/waybills/collect/deliver',{id:'sent',recipient:'buyer',seals:['seal-a']},{role:'carrier'});
    assert.deepEqual(delivery.items,[{item:'a',seal:'seal-a',certificate:'cert-a'}]);
    const complete=await app.query('/desk/orders/sale/status');
    assert.equal(complete.complete,false);
    assert.deepEqual(complete.delivered,['a']);
    assert.equal((await app.query('/desk/reconcile')).ok,true);
    assert.equal(hold.id,'screen');
});

test('撤证阻止后续送达并保留柜台已发的证书和签收记录',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['a']);
    await app.ready('a');
    await app.doIt('/waybills',{id:'first',carrier:'truck',items:[app.piece('a')]});
    await app.doIt('/waybills/first/accept',{seals:['seal-a']},{role:'carrier'});
    app.set(today+2);
    await app.doIt('/certificates/cert-a/revoke',{expected:8,reason:'核对资料后撤销'});
    const certificate=await app.query('/certificates/cert-a',{role:'merchant'});
    assert.equal(certificate.certificate.revokedAt,today+2);
    assert.equal(certificate.effective,false);
    const unable=await app.call('/waybills/first/deliver',{id:'sent',recipient:'buyer',seals:['seal-a']},
        {role:'carrier',expect:409});
    assert.equal(unable.code,'inactive_certificate');
    const queue=await app.query('/desk/operations');
    assert.equal(queue.results[0].actions[0].action,'stop_unconfirmed_delivery');
    const old=await app.query('/waybills/first/proof');
    assert.equal(old.waybill.acceptedAt,today);
    assert.deepEqual(old.waybill.certificates,['cert-a']);
    assert.deepEqual(old.pieces[0].issues,['revoked']);
    assert.equal((await app.query('/carrier/work',{role:'carrier'})).waybills[0].next,'await_desk');
});

test('拒收退回按原运单完整交割后才允许重新发运',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['a','b']);
    await app.ready('a');
    await app.ready('b');
    await app.doIt('/waybills',{id:'failed',carrier:'truck',items:[app.piece('a'),app.piece('b')]});
    const first=await app.call('/waybills/failed/reject',{reason:'拒收',items:[app.piece('a',8)]},
        {role:'carrier',expect:409});
    assert.equal(first.code,'pickup_return_incomplete');
    const second=await app.doIt('/waybills/failed/reject',{reason:'转运资源不足',
        items:[app.piece('a',8),app.piece('b',8)]},{role:'carrier'});
    assert.equal(second.waybill.rejectedAt,today);
    assert.equal(second.receipts[0].purpose,'carrier_return');
    const item=await app.query('/items/a');
    assert.equal(item.item.status,'certified');
    assert.equal(item.item.revision,9);
    const dead=await app.call('/waybills/failed/accept',{seals:['seal-a','seal-b']},{role:'carrier',expect:409});
    assert.equal(dead.code,'waybill_state');
    await app.doIt('/waybills',{id:'fresh',carrier:'truck',items:[app.piece('a',9),app.piece('b',9)]});
    const check=await app.query('/desk/shipments?from='+today+'&to='+(today+1));
    assert.deepEqual(check.totals,{dispatched:2,rejected:1,delivered:0,active:1,attention:0});
    assert.equal((await app.query('/desk/reconcile')).ok,true);
});

test('通知签收保留当初事实，运单拒收后业务状态变化可追踪',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['p']);
    await app.ready('p');
    await app.doIt('/items/p/briefings',{id:'cert-notice',kind:'certificate_ready'});
    await app.doIt('/waybills',{id:'w',carrier:'truck',items:[app.piece('p')]});
    const posted=await app.doIt('/items/p/briefings',{id:'dispatch-notice',kind:'dispatch'});
    assert.equal(posted.basis,'w');
    const duplicate=await app.call('/items/p/briefings',{id:'repeat',kind:'dispatch'},{expect:409});
    assert.equal(duplicate.code,'briefing_already_sent');
    await app.doIt('/briefings/dispatch-notice/ack',{note:'已收到发运提示'},{role:'merchant'});
    app.set(today+3);
    await app.doIt('/waybills/w/reject',{reason:'当次线路停办',items:[app.piece('p',8)]},{role:'carrier'});
    const reopen=await app.query('/briefings',{role:'merchant'});
    const notices=new Map(reopen.rows.map((r:{id:string})=>[r.id,r]));
    assert.equal((notices.get('dispatch-notice') as {current:boolean}).current,false);
    assert.equal((notices.get('cert-notice') as {current:boolean}).current,true);
    assert.deepEqual((await app.query('/briefings?pending=1',{role:'merchant'})).rows.map((r:{id:string})=>r.id),['cert-notice']);
    const ready=await app.query('/desk/queue?stage=dispatch');
    assert.equal(ready.items[0].id,'p');
    assert.equal((await app.query('/carrier/work',{role:'carrier'})).waybills[0].next,'returned');
});

test('营业窗口复查能区分工作时长、超时归仓和未占用时间',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['x','y']);
    app.set(today+5);
    await app.receive('x');
    await app.assign('x');
    await app.submit('x');
    app.set(today+38);
    const report=await app.report('x');
    assert.equal(report.at,today+38);
    app.set(today+40);
    await app.receive('y');
    await app.assign('y');
    await app.submit('y');
    app.set(today+50);
    const result=await app.query('/labs/lab-a/load?from='+(today+7)+'&to='+(today+48));
    assert.equal(result.counts.completed,1);
    assert.equal(result.counts.overdue,1);
    assert.equal(result.utilization.assignmentMinutes,39);
    assert.equal(result.utilization.availableMinutes,41);
    assert.equal(result.utilization.peak,1);
    assert.equal(result.utilization.fullMinutes,39);
    assert.deepEqual(result.awaitingReturn.map((r:{item:string})=>r.item),['x']);
    await app.back('x');
    const later=await app.query('/labs/lab-a/load?from='+(today+7)+'&to='+(today+48));
    assert.deepEqual(later.awaitingReturn,[]);
});

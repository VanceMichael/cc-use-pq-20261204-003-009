import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { findings,intake,photo,system,today } from './support.js';

test('机构设备停用时先退样再释放名额，旧报告仍不可追加',async t=>{
    const app=await system(t);
    await app.defaults({second:true});
    await app.order(['a']);
    await app.receive('a');
    await app.assign('a');
    await app.submit('a');
    app.set(today+3);
    const issue=await app.doIt('/assignments/lab-a/incident',{id:'inc',expected:4,category:'facility',
        reason:'本时段设备停用',photos:[photo('one'),photo('two')]},{role:'lab'});
    assert.equal(issue.state,'reported');
    const bad=await app.call('/assignments/lab-a/report',{id:'old',expected:5,seal:'seal-a',measuredMg:8200,
        identifiedMaterial:'jade',findings:findings()},{role:'lab',expect:409});
    assert.equal(bad.code,'lab_incident');
    const blocked=await app.call('/incidents/inc/close',{expected:5,outcome:'reassign',note:'还没有退样'},{expect:409});
    assert.equal(blocked.code,'incident_unreturned');
    const returned=await app.doIt('/incidents/inc/return',{expected:5,seal:'seal-a',photos:[photo('return')]},{role:'lab'});
    assert.equal(returned.handoff.to,'desk');
    const closed=await app.doIt('/incidents/inc/close',{expected:6,outcome:'reassign',note:'实物无损，可另行送检'});
    assert.equal(closed.item.status,'received');
    const history=await app.query('/items/a');
    assert.equal(history.assignments[0].state,'cancelled');
    assert.equal(history.reports.length,0);
    assert.equal(history.item.transfers.length,3);
    app.set(today+7);
    const availability=await app.query('/labs/lab-a/load?from='+today+'&to='+(today+7));
    assert.equal(availability.counts.cancelled,1);
    assert.equal(availability.utilization.assignmentMinutes,3);
    const next=await app.doIt('/items/a/assign',{expected:7,id:'new'});
    assert.ok(next.lab==='lab-a'||next.lab==='lab-b');
});

test('盘点冻结缺件后不得发运，解除的旧记录仍可查询',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['a','b']);
    await app.ready('a');
    await app.receive('b');
    const evidence=await app.query('/desk/inventory');
    assert.deepEqual(evidence.stock.map((r:{seal:string})=>r.seal),['seal-a','seal-b']);
    const wrong=await app.call('/desk/inventory',{id:'scan',suspendMissing:true,expected:[
        {seal:'seal-a',revision:6},{seal:'seal-b',revision:2}],scans:[]},{expect:409});
    assert.equal(wrong.code,'stale_inventory');
    const recorded=await app.doIt('/desk/inventory',{id:'scan',suspendMissing:true,expected:evidence.stock,
        scans:[{seal:'seal-b',photos:[photo('ok')]},{seal:'unrecognized',photos:[photo('odd')]}]});
    assert.deepEqual(recorded.missing,['seal-a']);
    assert.deepEqual(recorded.unexpected,['unrecognized']);
    const suspended=await app.call('/waybills',{id:'ship',carrier:'truck',items:[app.piece('a',8)]},{expect:409});
    assert.equal(suspended.code,'active_hold');
    const holdId=recorded.marked[0];
    await app.doIt('/holds/'+holdId+'/resolve',{expected:8,resolution:'找回原实物并核验封条'});
    const read=await app.query('/desk/inventory/scan');
    assert.deepEqual(read.missing,['seal-a']);
    assert.deepEqual(read.activeHolds,[]);
    const shipped=await app.doIt('/waybills',{id:'ship',carrier:'truck',items:[app.piece('a',9)]});
    assert.deepEqual(shipped.items,['a']);
    const facts=await app.query('/items/b/evidence');
    assert.ok(facts.images.some((r:{where:{role:string}[]})=>r.where.some(ref=>ref.role==='inventory')));
});

test('退回先形成通知，由原商家核对实际封样后签收',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['a']);
    await app.receive('a');
    const notice=await app.doIt('/items/a/return-notice',{id:'ret',expected:2,seal:'seal-a',
        photos:[photo('return-label')],cause:'商家取消尚未送检业务'});
    assert.equal(notice.order,'sale');
    const blocked=await app.call('/items/a/assign',{id:'bad',expected:3},{expect:409});
    assert.equal(blocked.code,'pending_return');
    const msg=await app.doIt('/items/a/briefings',{id:'notify',kind:'merchant_return'});
    assert.equal(msg.basis,'ret');
    const inbox=await app.query('/briefings?pending=1',{role:'merchant'});
    assert.equal(inbox.rows[0].current,true);
    const stranger=await app.call('/returns/ret/accept',{expected:3,seal:'seal-a',photos:[photo('ret-check')]},
        {role:'merchant',actor:'second',expect:403});
    assert.equal(stranger.code,'forbidden');
    await app.doIt('/briefings/notify/ack',{note:'已到柜台取货'},{role:'merchant'});
    const result=await app.doIt('/returns/ret/accept',{expected:3,seal:'seal-a',photos:[photo('ret-check')]},{role:'merchant'});
    assert.equal(result.handoff.to,'merchant:seller');
    assert.equal((await app.query('/returns',{role:'merchant'})).length,0);
    assert.equal((await app.query('/briefings',{role:'merchant'})).rows[0].current,false);
    const done=await app.query('/desk/orders/sale/status');
    assert.deepEqual(done.returned,['a']);
    assert.equal(done.complete,true);
});

test('重启后可重放旧回执，失败未写入历史，交易完整性可复验',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['a']);
    const first=await app.call('/items/a/receive',intake('a'),{expect:200,key:'physical'});
    assert.equal(first.replayed,false);
    const bad=await app.call('/items/a/assign',{id:'new',expected:1},{expect:409});
    assert.equal(bad.code,'stale_version');
    assert.equal((await(await app.actual('/health')).json()).version,first.version);
    await app.restart();
    const old=await app.call('/items/a/receive',intake('a'),{expect:200,key:'physical'});
    assert.equal(old.replayed,true);
    assert.equal(old.version,first.version);
    assert.deepEqual(old.result,first.result);
    const rejected=await app.call('/items/a/receive',intake('a',{weightMg:8200}),{expect:409,key:'physical'});
    assert.equal(rejected.code,'same_key_different_request');
    const audit=await app.query('/desk/history?subject=a&limit=1');
    assert.equal(audit.events.length,1);
    assert.equal(audit.events[0].operation,'arrive');
    assert.equal(audit.next,null);
    const valid=await app.query('/desk/check-ledger');
    assert.equal(valid.version,first.version);
    const sql=new DatabaseSync(app.file);
    sql.prepare('UPDATE actions SET event_hash=? WHERE version=?').run('wrong',first.version);
    sql.close();
    const corrupted=await app.call('/desk/check-ledger',undefined,{expect:500});
    assert.equal(corrupted.code,'internal_error');
});

test('本地入口拒绝坏 JSON、岗位越界与保留对象编号',async t=>{
    const app=await system(t);
    assert.equal((await app.actual('/orders')).status,401);
    const malformed=await app.actual('/merchants',{method:'POST',body:'{',headers:{
        'content-type':'application/json','idempotency-key':'x','x-inspection-user':'desk','x-inspection-role':'desk'}});
    assert.equal(malformed.status,400);
    const invalid=await app.call('/merchants',{id:'constructor',name:'失败',allowed:['jade']},{expect:422});
    assert.equal(invalid.code,'id');
    assert.equal((await app.call('/desk/queue',undefined,{role:'merchant',expect:403})).code,'forbidden');
    assert.equal((await app.query('/desk/check-ledger')).version,0);
});

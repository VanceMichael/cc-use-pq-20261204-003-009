import assert from 'node:assert/strict';
import test from 'node:test';
import { findings,intake,labs,object,photo,system,today } from './support.js';

test('商家订单内标签唯一，同一封条不能绑定不同实物',async t=>{
    const app=await system(t);
    await app.defaults();
    const badOrder=await app.call('/orders',{id:'sale',policy:'std',destination:'buyer',
        items:[object('a'),object('b',{label:'tag-a'})]},{role:'merchant',expect:422});
    assert.equal(badOrder.code,'duplicate_label');
    const saved=await app.order(['a','b']);
    assert.deepEqual(saved.items,['a','b']);
    const badAppearance=await app.call('/items/a/receive',intake('a',{appearance:'红色'}),{expect:422});
    assert.equal(badAppearance.code,'appearance_mismatch');
    const dupPicture=await app.call('/items/a/receive',intake('a',{photos:[
        photo('same'),{...photo('same'),id:'new-id'},
    ]}),{expect:422});
    assert.equal(dupPicture.code,'duplicated_image');
    const first=await app.receive('a');
    assert.equal(first.receipt.to,'desk');
    assert.equal(first.item.revision,2);
    const duplicateSeal=await app.call('/items/b/receive',intake('b',{seal:'seal-a'}),{expect:409});
    assert.equal(duplicateSeal.code,'existing_id');
    const read=await app.query('/orders/sale',{role:'merchant'});
    assert.deepEqual(read.counts,{received:1,expected:1});
    assert.equal((await app.call('/orders/sale',undefined,{role:'merchant',actor:'second',expect:403})).code,'forbidden');
    assert.equal((await app.query('/orders',{role:'merchant',actor:'second'})).orders.length,0);
});

test('跨数据库连接分派时独立机构容量不被重复占用',async t=>{
    const app=await system(t);
    await app.defaults({second:true});
    await app.order(['first','later']);
    await app.receive('first');
    await app.receive('later');
    const peer=await app.other();
    const outcomes=await Promise.all([
        app.call('/items/first/assign',{id:'first-job',expected:2},{expect:200}),
        app.call('/items/later/assign',{id:'later-job',expected:2},{expect:200},peer.base),
    ]);
    assert.deepEqual(outcomes.map(row=>row.result.lab).sort(),['lab-a','lab-b']);
    const work=await app.query('/labs/lab-a/work',{role:'lab'});
    assert.equal(work.assignments.length,1);
    assert.equal(work.assignments[0].revision,3);
    assert.equal((await app.call('/labs/lab-b/work',undefined,{role:'lab',expect:403})).code,'forbidden');
    const options=await app.query('/items/first/labs');
    assert.ok(options.every((r:{blockers:string[]})=>r.blockers.includes('capacity')));
});

test('独立性、检查能力和期限共同决定机构是否可分配',async t=>{
    const app=await system(t);
    await app.defaults({excluded:['seller']});
    await app.doIt('/labs',{...labs,id:'lab-b',checks:['weight']});
    await app.doIt('/labs',{...labs,id:'lab-c',windows:[{start:today,end:today+20}]});
    await app.order(['x']);
    await app.receive('x');
    const matches=await app.query('/items/x/labs');
    assert.deepEqual(matches.map((x:{lab:string;blockers:string[]})=>[x.lab,x.blockers]),[
        ['lab-a',['seller_conflict']],['lab-b',['out_of_scope']],['lab-c',['no_office_window']],
    ]);
    const fail=await app.call('/items/x/assign',{id:'none',expected:2},{expect:409});
    assert.equal(fail.code,'no_lab');
    assert.equal((await app.query('/items/x')).item.revision,2);
    const report=await app.query('/desk/queue?stage=allocate_lab');
    assert.deepEqual(report.totals,{allocate_lab:1});
    assert.equal(report.items[0].reason,'no_eligible_lab');
});

test('过期任务释放容量后才能新派，旧样本扫描不能复活',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['x']);
    await app.receive('x');
    const first=await app.assign('x');
    app.set(first.due);
    const overdue=await app.query('/desk/overdue');
    assert.equal(overdue.at(0).next,'cancel_or_reschedule');
    const hold=await app.call('/assignments/lab-x/sample',{expected:3,seal:'seal-x',photos:[photo('old')]},{expect:409});
    assert.equal(hold.code,'assignment_expired');
    const later=await app.doIt('/assignments/lab-x/cancel',{expected:3});
    assert.equal(later.assignment.state,'cancelled');
    const fresh=await app.doIt('/items/x/assign',{expected:4,id:'new-job'});
    assert.equal(fresh.lab,'lab-a');
    assert.equal((await app.query('/items/x')).assignments.length,2);
    assert.equal((await app.query('/labs/lab-a/work')).assignments.at(0).id,'new-job');
});

test('报告的必检项、称重和材质各自保留失败理由并阻止签证',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['x']);
    await app.receive('x');
    await app.assign('x');
    await app.submit('x');
    const cross=await app.call('/assignments/lab-x/report',{expected:4,id:'cross',seal:'seal-x',measuredMg:8200,
        identifiedMaterial:'jade',findings:findings()},{role:'lab',actor:'other',expect:403});
    assert.equal(cross.code,'forbidden');
    const result=await app.report('x',{measuredMg:8240,identifiedMaterial:'crystal',findings:findings('appearance')});
    assert.deepEqual(result.reasons,['missing:appearance','material_mismatch','weight_mismatch']);
    assert.equal(result.conforms,false);
    const store=await app.query('/desk/queue');
    assert.equal(store.items[0].next,'await_lab_return');
    await app.back('x');
    const cert=await app.call('/items/x/certificate',{expected:6,id:'no',report:'report-x'},{expect:409});
    assert.equal(cert.code,'certificate_state');
    app.set(today+5);
    const coverage=await app.query('/desk/report-coverage?from='+today+'&to='+(today+1));
    assert.equal(coverage.reported,1);
    assert.equal(coverage.groups[0].checks.appearance.missing,1);
    assert.equal(coverage.groups[0].checks.weight.passed,1);
    assert.equal(coverage.conforming,0);
});

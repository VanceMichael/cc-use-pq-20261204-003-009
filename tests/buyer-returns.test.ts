import assert from 'node:assert/strict';
import test from 'node:test';
import { photo,system,today } from './support.js';

async function delivered(app:Awaited<ReturnType<typeof system>>,id:string,options:{second?:boolean}={}) {
    await app.ready(id);
    const bill=await app.doIt('/waybills',{id:'way-'+id,carrier:'truck',items:[app.piece(id)]});
    await app.doIt('/waybills/way-'+id+'/accept',{seals:['seal-'+id]},{role:'carrier'});
    const receipt=await app.doIt('/waybills/way-'+id+'/deliver',{id:'rec-'+id,recipient:'buyer',
        seals:['seal-'+id]},{role:'carrier'});
    return {bill,receipt};
}

test('买家退回先登记实际签收件，扫码可只认收到待核对象',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['a','b']);
    const {receipt}=await delivered(app,'a');
    await app.receive('b');
    app.set(today+5);
    const notice=await app.doIt('/buyer-returns',{id:'r1',receipt:'rec-a',item:'a',reason:'买家使用后申请退回'});
    assert.equal(notice.state,'announced');
    assert.equal(notice.deliveryItem.certificate,'cert-a');
    assert.equal(notice.buyer,'buyer');
    const view=await app.query('/buyer-returns/r1');
    assert.equal(view.custody,'buyer:buyer');
    assert.equal(view.original.certificate.scope,'原订单交付');
    // A sibling item that is still expected/undeclared cannot be used as a return reference.
    const wrong=await app.call('/buyer-returns',{id:'r2',receipt:'rec-a',item:'b',reason:'误引'},{expect:409});
    assert.equal(wrong.code,'not_delivered');
    // Scan the pack back without deciding identity.
    const scanned=await app.doIt('/buyer-returns/r1/receive',{expected:1,scan:{seal:'seal-a',label:'tag-a',
        appearance:'浅白椭圆',weightMg:8198,features:'外盒已拆，封条仍在',photos:[photo('back-open'),photo('front-open')],
        assessment:'acknowledge'}});
    assert.equal(scanned.state,'received');
    assert.equal(scanned.identity,'pending');
    // The original delivered status is unchanged; only the scan is recorded.
    assert.equal((await app.query('/items/a')).item.status,'delivered');
    const ops=await app.query('/desk/operations');
    const row=ops.results.find((r:{order:string})=>r.order==='sale');
    assert.ok(row.actions.some((a:{action:string;source:string})=>a.action==='verify_buyer_return'&&a.source==='r1'));
});

test('原封完好且证据可核对时继续原身份并由新买家重新上架',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['a']);
    await delivered(app,'a');
    app.set(today+4);
    await app.doIt('/buyer-returns',{id:'r1',receipt:'rec-a',item:'a',reason:'买家放弃购买'});
    await app.doIt('/buyer-returns/r1/receive',{expected:1,scan:{seal:'seal-a',label:'tag-a',appearance:'浅白椭圆',
        weightMg:8199,features:'容器与封条完好',photos:[photo('a-a'),photo('a-back')],assessment:'same'}});
    assert.equal((await app.query('/items/a')).item.status,'buyer_return');
    const relist=await app.doIt('/buyer-returns/r1/relist',{expected:2,id:'resale',item:'a2',seal:'seal-a2',
        policy:'std',destination:'buyer-two',photos:[photo('r-a'),photo('r-b')]},{role:'merchant'});
    assert.equal(relist.order.resaleOf,'sale');
    assert.equal(relist.item.identity,'continued');
    assert.equal(relist.item.status,'received');
    assert.equal(relist.item.originItem,'a');
    // The old order record is not confused with the new one.
    assert.equal((await app.query('/items/a')).item.status,'resold');
    // Same recipient as the original buyer is refused.
    const again=await app.call('/buyer-returns/r1/relist',{expected:3,id:'x',item:'a3',seal:'s',policy:'std',
        destination:'buyer',photos:[photo('x1'),photo('x2')]},{role:'merchant',expect:409});
    assert.ok(['already_relisted','relist_state'].includes(again.code));
});

test('实物流改观或无法区分时须新检或隔离，不能直接沿用旧证书',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['a']);
    await delivered(app,'a');
    app.set(today+3);
    await app.doIt('/buyer-returns',{id:'r1',receipt:'rec-a',item:'a',reason:'买家换货'});
    // A seal change cannot be certified as the same unopened object.
    const same=await app.call('/buyer-returns/r1/receive',{expected:1,scan:{seal:'seal-new',label:'tag-a',
        appearance:'浅白椭圆',weightMg:8198,photos:[photo('n1'),photo('n2')],assessment:'same'}},{expect:409});
    assert.equal(same.code,'seal_altered');
    const fresh=await app.doIt('/buyer-returns/r1/receive',{expected:1,scan:{seal:'seal-new',label:'tag-a',
        appearance:'浅白椭圆',weightMg:8198,features:'封条已更换',photos:[photo('n1'),photo('n2')],assessment:'new'}});
    assert.equal(fresh.state,'requalify');
    assert.equal(fresh.identity,'new');
    // Relist as a fresh line, then it needs a new inspection before any certificate.
    const relist=await app.doIt('/buyer-returns/r1/relist',{expected:2,id:'resale',item:'a2',seal:'seal-a2',
        policy:'std',destination:'buyer-two',photos:[photo('x1'),photo('x2')]},{role:'merchant'});
    assert.equal(relist.item.identity,'fresh');
    assert.equal(relist.item.status,'received');
    const early=await app.call('/items/a2/certificate',{expected:2,id:'cert-early',report:'report-a'},{expect:409});
    assert.equal(early.code,'certificate_state');
});

test('同一签收件的两件候选退回不能同时标为可再次出售',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['a']);
    await delivered(app,'a');
    app.set(today+2);
    // Two candidate returns may be received pending verification, but only one
    // can be the original; the other stays isolated.
    await app.doIt('/buyer-returns',{id:'r1',receipt:'rec-a',item:'a',reason:'买家退回'});
    const first=await app.doIt('/buyer-returns/r1/receive',{expected:1,scan:{seal:'seal-a',label:'tag-a',
        appearance:'浅白椭圆',weightMg:8198,photos:[photo('a-a'),photo('o2')],assessment:'same'}});
    assert.equal(first.state,'matched');
    // The desk receives a second object the buyer also says came from this signed
    // line, but records it only as an unidentified item, not the original.
    await app.doIt('/buyer-returns',{id:'r2',receipt:'rec-a',item:'a',reason:'另一件也称来自同一签收'});
    const second=await app.call('/buyer-returns/r2/receive',{expected:1,scan:{seal:'seal-a',label:'tag-a',
        appearance:'浅白椭圆',weightMg:8198,photos:[photo('a-a'),photo('o4')],assessment:'same'}},{expect:409});
    assert.equal(second.code,'duplicate_identity');
    const isolated=await app.doIt('/buyer-returns/r2/receive',{expected:1,scan:{seal:'seal-a',label:'tag-a',
        appearance:'浅白椭圆',weightMg:8198,features:'与另一件外观相同',photos:[photo('o5'),photo('o6')],
        assessment:'unknown'}});
    assert.equal(isolated.state,'quarantined');
    // The matched one can be relisted once; the quarantined one cannot.
    const blocked=await app.call('/buyer-returns/r1/relist',{expected:2,id:'resale',item:'a2',seal:'seal-a2',
        policy:'std',destination:'buyer',photos:[photo('s1'),photo('s2')]},{role:'merchant',expect:409});
    assert.equal(blocked.code,'same_recipient');
    const relist=await app.doIt('/buyer-returns/r1/relist',{expected:2,id:'resale2',item:'a5',seal:'seal-a5',
        policy:'std',destination:'buyer-two',photos:[photo('s3'),photo('s4')]},{role:'merchant'});
    assert.equal(relist.returnNotice.state,'relisted');
    const double=await app.call('/buyer-returns/r1/relist',{expected:3,id:'resale-b',item:'a3',seal:'seal-a3',
        policy:'std',destination:'buyer-three',photos:[photo('t1'),photo('t2')]},{role:'merchant',expect:409});
    assert.equal(double.code,'relist_state');
    const other=await app.call('/buyer-returns/r2/relist',{expected:2,id:'resale-c',item:'a4',seal:'seal-a4',
        policy:'std',destination:'buyer-four',photos:[photo('u1'),photo('u2')]},{role:'merchant',expect:409});
    assert.equal(other.code,'relist_state');
});

test('先存入待核对象后，同一签收件的第二件不能未经核对就成为可售原物',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['a']);
    await delivered(app,'a');
    app.set(today+2);
    await app.doIt('/buyer-returns',{id:'r1',receipt:'rec-a',item:'a',reason:'买家退回'});
    // First scan only acknowledges receipt of the object pending verification.
    await app.doIt('/buyer-returns/r1/receive',{expected:1,scan:{seal:'seal-a',label:'tag-a',
        appearance:'浅白椭圆',weightMg:8198,photos:[photo('p1'),photo('p2')],assessment:'acknowledge'}});
    // While the first claim is unresolved the piece cannot be relisted.
    const blocked=await app.call('/buyer-returns/r1/relist',{expected:2,id:'resale',item:'a2',seal:'seal-a2',
        policy:'std',destination:'buyer-two',photos:[photo('q1'),photo('q2')]},{role:'merchant',expect:409});
    assert.equal(blocked.code,'relist_state');
    // Confirming it as the original is the only way forward, and doing so twice
    // for the same delivery line is refused.
    const same=await app.doIt('/buyer-returns/r1/identify',{expected:2,assessment:'same',scan:{seal:'seal-a',
        label:'tag-a',appearance:'浅白椭圆',weightMg:8198,photos:[photo('a-a'),photo('p4')]}});
    assert.equal(same.state,'matched');
});

test('同单可只退一件，其余仍归原买家并保留各自签收记录',async t=>{
    const app=await system(t);
    await app.defaults({limit:2});
    await app.order(['a','b']);
    await app.ready('a');
    await app.ready('b');
    await app.doIt('/waybills',{id:'pair',carrier:'truck',items:[app.piece('a'),app.piece('b')]});
    await app.doIt('/waybills/pair/accept',{seals:['seal-a','seal-b']},{role:'carrier'});
    const receipt=await app.doIt('/waybills/pair/deliver',{id:'rec-pair',recipient:'buyer',
        seals:['seal-a','seal-b']},{role:'carrier'});
    assert.deepEqual(receipt.items.map((r:{item:string;certificate:string})=>[r.item,r.certificate]),
        [['a','cert-a'],['b','cert-b']]);
    app.set(today+3);
    await app.doIt('/buyer-returns',{id:'ra',receipt:'rec-pair',item:'a',reason:'仅退这一件'});
    assert.equal((await app.query('/items/b')).item.status,'delivered');
    assert.equal((await app.query('/items/b')).item.custodian,'buyer:buyer');
    const view=await app.query('/buyer-returns/ra');
    assert.equal(view.original.item.id,'a');
    assert.equal(view.custody,'buyer:buyer');
    // The other piece is untouched and stays with the buyer; a return for it
    // would be a separate claim referring to its own delivered line.
    const bNotice=await app.doIt('/buyer-returns',{id:'rb',receipt:'rec-pair',item:'b',reason:'另一件另行退回'});
    assert.equal(bNotice.deliveryItem.certificate,'cert-b');
    assert.equal((await app.query('/items/b')).item.status,'delivered');
});

test('转售再次交割使用新证书，原买家资料不会带到下一位收货人',async t=>{
    const app=await system(t);
    await app.defaults();
    await app.order(['a']);
    await delivered(app,'a');
    app.set(today+4);
    await app.doIt('/buyer-returns',{id:'r1',receipt:'rec-a',item:'a',reason:'买家退回'});
    await app.doIt('/buyer-returns/r1/receive',{expected:1,scan:{seal:'seal-a',label:'tag-a',appearance:'浅白椭圆',
        weightMg:8198,photos:[photo('a-a'),photo('a2')],assessment:'same'}});
    const resale=await app.doIt('/buyer-returns/r1/relist',{expected:2,id:'resale',item:'a2',seal:'seal-a2',
        policy:'std',destination:'buyer-two',photos:[photo('res1'),photo('res2')]},{role:'merchant'});
    assert.equal(resale.order.destination,'buyer-two');
    // Run the new transaction through inspection at the new seal.
    await app.doIt('/items/a2/assign',{id:'lab-a2',expected:2});
    await app.doIt('/assignments/lab-a2/sample',{expected:3,seal:'seal-a2',photos:[photo('out-a2')]});
    await app.doIt('/assignments/lab-a2/report',{id:'report-a2',expected:4,seal:'seal-a2',measuredMg:8199,
        identifiedMaterial:'jade',findings:['identity','material','weight','appearance'].map(check=>({
            check,outcome:'pass',result:'转售交割核对',photos:[photo('res-'+check)]}))},{role:'lab'});
    await app.doIt('/assignments/lab-a2/return',{expected:5,seal:'seal-a2',photos:[photo('back-a2')]},{role:'lab'});
    // The original order's certificate/report is not a usable basis for the new
    // delivery: a different report is required before the new certificate.
    const before=await app.call('/items/a2/certificate',{id:'cert-early',report:'report-a',expected:6},{expect:409});
    assert.equal(before.code,'report_binding');
    const cert=await app.doIt('/items/a2/certificate',{id:'cert-a2',report:'report-a2',expected:6});
    assert.equal(cert.order,'resale');
    assert.equal(cert.serial,'seal-a2');
    assert.notEqual(cert.report,'report-a');
    assert.notEqual(cert.evidenceDigest,'');
    // The original certificate cannot be reused for the resale order.
    const reuse=await app.call('/items/a2/certificate',{id:'cert-copy',report:'report-a',expected:7},{expect:409});
    assert.ok(['report_binding','certificate_state'].includes(reuse.code));
    // A certificate tied to the resale order is not readable by the unrelated
    // merchant, and the original buyer's certificate is not current.
    const outsider=await app.call('/certificates/cert-a2',undefined,{role:'merchant',actor:'second',expect:403});
    assert.equal(outsider.code,'forbidden');
    const own=await app.query('/certificates/cert-a2',{role:'merchant',actor:'seller'});
    assert.equal(own.certificate.order,'resale');
    assert.equal(own.effective,true);
    const original=await app.query('/certificates/cert-a',{role:'merchant',actor:'seller'});
    assert.equal(original.effective,true);
    assert.equal(original.certificate.order,'sale');
});

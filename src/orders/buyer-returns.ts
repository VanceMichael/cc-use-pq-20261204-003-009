import {
    assertVersion,compare,conflict,find,forbid,invalid,save,
    type Actor,type BuyerReturn,type Handoff,type Item,type Order,type Photo,type State,
} from '../model.js';
import { usablePhotos } from './intake.js';

export type Assessment='same'|'new'|'unknown'|'acknowledge';

interface Scan {
    seal:string;
    label:string;
    appearance:string;
    weightMg:number;
    features?:string;
    photos:Photo[];
    assessment:Assessment;
}

function returnOrder(state:State,ret:BuyerReturn) {
    return find(state.orders,ret.order,'order');
}

function originalItem(state:State,ret:BuyerReturn) {
    return find(state.items,ret.deliveryItem.item,'item');
}

function deliveryLine(state:State,ret:BuyerReturn) {
    const receipt=find(state.deliveries,ret.receipt,'delivery');
    return receipt.items.find(row=>row.item===ret.deliveryItem.item
        &&row.seal===ret.deliveryItem.seal&&row.certificate===ret.deliveryItem.certificate);
}

function deliveredToBuyer(state:State,ret:BuyerReturn) {
    const item=originalItem(state,ret);
    return item.transfers.some(row=>row.purpose==='delivered'&&row.to==='buyer:'+ret.buyer
        &&row.seal===ret.deliveryItem.seal);
}

function originalEvidence(state:State,item:Item) {
    const digests=new Set<string>();
    const add=(photos:Photo[])=>photos.forEach(photo=>digests.add(photo.digest));
    if (item.intake) {
        add(item.intake.photos);
    }
    for (const handoff of item.transfers) {
        if (['received','released','delivered'].includes(handoff.purpose)) {
            add(handoff.photos);
        }
    }
    return digests;
}

function claimedSame(state:State,ret:BuyerReturn) {
    return Object.values(state.buyerReturns).filter(row=>row.id!==ret.id&&row.receipt===ret.receipt
        &&row.deliveryItem.item===ret.deliveryItem.item&&row.identity==='same'
        &&['matched','relisted'].includes(row.state));
}

function claimedRelisted(state:State,ret:BuyerReturn) {
    return Object.values(state.buyerReturns).find(row=>row.id!==ret.id&&row.receipt===ret.receipt
        &&row.deliveryItem.item===ret.deliveryItem.item&&row.state==='relisted');
}

function custodyFor(ret:BuyerReturn) {
    switch(ret.state) {
        case 'announced': return 'buyer:'+ret.buyer;
        case 'declined': return ret.intake?'desk':'buyer:'+ret.buyer;
        case 'relisted': return 'resale:'+ret.resaleOrder;
        default: return 'desk';
    }
}

function checkSame(state:State,ret:BuyerReturn,scan:Scan) {
    const item=originalItem(state,ret);
    const order=returnOrder(state,ret);
    const intake=item.intake;
    if (!intake) {
        invalid('no_original_intake','原实物没有入仓记录，无法核对原封与影像');
    }
    const certificate=state.certificates[ret.deliveryItem.certificate];
    if (!certificate||certificate.revokedAt!==undefined) {
        conflict('certificate_unusable','原证书已撤销，不能据此继续原身份');
    }
    if (scan.seal!==ret.deliveryItem.seal) {
        conflict('seal_altered','退回实物的封条与签收封条不符，不能认作原封');
    }
    if (scan.label!==intake.label||scan.appearance!==intake.appearance) {
        conflict('appearance_altered','标签或外观与原实物入仓记录不一致');
    }
    if (Math.abs(scan.weightMg-intake.weightMg)>order.policy.toleranceMg) {
        conflict('weight_altered','退回实物重量超出原记录容差');
    }
    const known=originalEvidence(state,item);
    if (!scan.photos.some(photo=>known.has(photo.digest))) {
        conflict('evidence_unmatched','退回影像与原实物任一留存影像都无法对应');
    }
    if (claimedSame(state,ret).length) {
        conflict('duplicate_identity','同一签收件已有一件被认作原物，不能再次认作同一件');
    }
}

function checkNew(state:State,ret:BuyerReturn,scan:Scan) {
    const item=originalItem(state,ret);
    const order=returnOrder(state,ret);
    const intake=item.intake;
    if (!intake) {
        return;
    }
    const changed=scan.seal!==ret.deliveryItem.seal
        ||scan.label!==intake.label
        ||scan.appearance!==intake.appearance
        ||Math.abs(scan.weightMg-intake.weightMg)>order.policy.toleranceMg;
    if (!changed) {
        conflict('unchanged_object','实物仍与原封一致，应继续原身份或保持待核，不能直接判为新物');
    }
}

function applyAssessment(state:State,ret:BuyerReturn,scan:Scan,assessment:Assessment,actor:Actor,at:number) {
    if (assessment==='acknowledge') {
        ret.state='received';
        ret.identity='pending';
        return;
    }
    if (assessment==='same') {
        checkSame(state,ret,scan);
        ret.state='matched';
        ret.identity='same';
        ret.matchedAt=at;
        ret.matchedBy=actor.id;
        const item=originalItem(state,ret);
        if (item.status==='delivered'&&item.custodian==='buyer:'+ret.buyer) {
            item.transfers.push({from:item.custodian,to:'desk',seal:scan.seal,photos:scan.photos,
                by:actor.id,at,purpose:'buyer_return'});
            item.custodian='desk';
            item.status='buyer_return';
            item.revision+=1;
        }
        return;
    }
    if (assessment==='new') {
        checkNew(state,ret,scan);
        ret.state='requalify';
        ret.identity='new';
        ret.requalifyAt=at;
        ret.matchedBy=actor.id;
        return;
    }
    ret.state='quarantined';
    ret.identity='unknown';
    ret.quarantineAt=at;
    ret.quarantineReason=scan.features&&scan.features.trim()?scan.features:'退回实物无法确认身份';
    ret.matchedBy=actor.id;
}

export function openBuyerReturn(state:State,id:string,receiptId:string,itemId:string,reason:string,
    actor:Actor,at:number) {
    const receipt=find(state.deliveries,receiptId,'delivery');
    const item=find(state.items,itemId,'item');
    const line=receipt.items.find(row=>row.item===itemId);
    if (!line) {
        conflict('not_delivered','该签收回执没有这件实物');
    }
    const order=find(state.orders,item.order,'order');
    if (Object.hasOwn(state.buyerReturns,id)) {
        conflict('existing_id','退回编号已经使用：'+id);
    }
    // A competing claim may arrive while the first returned object is already at
    // the desk. Both may point at the same signed line; neither is the original
    // until the desk makes a same-object finding.
    if (!['delivered','buyer_return'].includes(item.status)) {
        conflict('not_with_buyer','只有实际交付并仍可追溯的物件才能按买家退回登记');
    }
    if (!deliveredToBuyer(state,{id,revision:1,order:order.id,receipt:receiptId,waybill:receipt.waybill,
        deliveryItem:line,buyer:receipt.recipient,reason,openedAt:at,openedBy:actor.id,
        state:'announced',identity:'pending'})) {
        conflict('not_with_buyer','只有实际交付给该买家的实物才能按买家退回登记');
    }
    const certificate=find(state.certificates,line.certificate,'certificate');
    if (certificate.item!==itemId||certificate.serial!==line.seal) {
        conflict('delivery_binding','原运单、证书与签收实物无法对应');
    }
    if (at<receipt.at) {
        conflict('return_time','买家退回登记不能早于原签收时间');
    }
    const row:BuyerReturn={id,revision:1,order:order.id,receipt:receiptId,waybill:receipt.waybill,
        deliveryItem:line,buyer:receipt.recipient,reason,openedAt:at,openedBy:actor.id,
        state:'announced',identity:'pending'};
    return save(state.buyerReturns,id,row);
}

export function receiveBuyerReturn(state:State,id:string,expected:number,scan:Scan,actor:Actor,at:number) {
    const ret=find(state.buyerReturns,id,'buyer_return');
    assertVersion(ret.revision,expected);
    if (ret.state!=='announced') {
        conflict('return_received','该退回已经接收或已结束');
    }
    if (ret.openedAt>at) {
        conflict('return_time','接收时间早于退回登记');
    }
    if (!deliveryLine(state,ret)) {
        conflict('delivery_binding','原签收回执与退回引用不再对应');
    }
    usablePhotos(scan.photos,2);
    ret.intake={seal:scan.seal,label:scan.label,appearance:scan.appearance,weightMg:scan.weightMg,
        photos:scan.photos,by:actor.id,at};
    ret.note=scan.features;
    // Receiving records what the desk actually scanned. It deliberately does not
    // move or relabel the original delivered piece until a same-object finding is
    // made, so an unverified scan never becomes the original by itself.
    applyAssessment(state,ret,scan,scan.assessment,actor,at);
    ret.revision+=1;
    return ret;
}

export function identifyBuyerReturn(state:State,id:string,expected:number,data:{
    seal:string;label:string;appearance:string;weightMg:number;features?:string;photos:Photo[];
},assessment:'same'|'new'|'unknown',actor:Actor,at:number) {
    const ret=find(state.buyerReturns,id,'buyer_return');
    assertVersion(ret.revision,expected);
    if (!['received','quarantined'].includes(ret.state)||ret.identity==='same'||ret.identity==='new') {
        conflict('identification_state','只有待核或隔离中的退回可以重新核对身份');
    }
    if (ret.intake&&ret.intake.at>at) {
        conflict('return_time','重新核对时间不能早于退回入库');
    }
    usablePhotos(data.photos,1);
    const scan:Scan={...data,assessment};
    applyAssessment(state,ret,scan,assessment,actor,at);
    ret.revision+=1;
    return ret;
}

export function quarantineBuyerReturn(state:State,id:string,expected:number,reason:string,actor:Actor,at:number) {
    const ret=find(state.buyerReturns,id,'buyer_return');
    assertVersion(ret.revision,expected);
    if (!['received','matched','requalify'].includes(ret.state)) {
        conflict('quarantine_state','只有柜台持有的退回实物可以转入隔离');
    }
    ret.state='quarantined';
    ret.identity='unknown';
    ret.quarantineAt=at;
    ret.quarantineReason=reason;
    ret.matchedBy=actor.id;
    ret.revision+=1;
    return ret;
}

export function declineBuyerReturn(state:State,id:string,expected:number,note:string,at:number) {
    const ret=find(state.buyerReturns,id,'buyer_return');
    assertVersion(ret.revision,expected);
    if (['relisted','declined'].includes(ret.state)) {
        conflict('return_finished','该退回已经重新上架或已拒绝');
    }
    if (ret.state==='matched'&&ret.intake) {
        conflict('matched_return','已核为原物的退回请按期重新上架或先转隔离');
    }
    ret.state='declined';
    ret.note=note;
    ret.revision+=1;
    return ret;
}

interface RelistInput {
    id:string;
    item:string;
    seal:string;
    policy:string;
    destination:string;
    label?:string;
    material?:Item['definition']['material'];
    appearance?:string;
    weightMg?:number;
    photos:Photo[];
}

export function relistBuyerReturn(state:State,id:string,expected:number,data:RelistInput,actor:Actor,at:number) {
    const ret=find(state.buyerReturns,id,'buyer_return');
    assertVersion(ret.revision,expected);
    const original=returnOrder(state,ret);
    if (actor.role!=='merchant'||actor.id!==original.merchant) {
        forbid('只有原商家可以决定这件退货重新上架');
    }
    if (!['matched','requalify'].includes(ret.state)||!ret.intake) {
        conflict('relist_state','只有已核身份或已判需新检的退回实物可以重新上架');
    }
    const peer=claimedRelisted(state,ret);
    if (peer) {
        conflict('already_relisted','同一签收件的另一件退回已重新上架，不能再次标为可售');
    }
    if (ret.identity==='same'&&claimedSame(state,ret).some(row=>row.state==='matched'&&row.id!==ret.id)) {
        conflict('duplicate_identity','同一签收件已有另一件被认作原物，不能同时上架');
    }
    const other=Object.values(state.buyerReturns).find(row=>row.id!==ret.id&&row.receipt===ret.receipt
        &&row.deliveryItem.item===ret.deliveryItem.item&&['matched','requalify'].includes(row.state)
        &&row.intake);
    if (other&&ret.state!=='relisted') {
        conflict('same_receipt_pending','同一签收件还有另一件待处理的退回，暂不能同时标为可售');
    }
    if (at<ret.intake.at) {
        conflict('relist_time','重新上架不能早于退回实物入库');
    }
    const rules=find(state.policies,data.policy,'policy');
    if (data.destination===original.destination) {
        conflict('same_recipient','再次出售须面向新的收货人，不能沿用原买家资料');
    }
    if (Object.hasOwn(state.orders,data.id)||Object.hasOwn(state.items,data.item)) {
        conflict('existing_id','新的转售订单或实物编号已经使用');
    }
    if (Object.hasOwn(state.seals,data.seal)) {
        conflict('existing_seal','转售实物需使用新的封条编号');
    }
    const source=originalItem(state,ret);
    const definition={
        id:data.item,
        label:data.label??ret.intake.label,
        material:data.material??source.definition.material,
        weightMg:data.weightMg??ret.intake.weightMg,
        appearance:data.appearance??ret.intake.appearance,
    };
    if (definition.weightMg<=0) {
        invalid('weight','转售实物重量无效');
    }
    usablePhotos(data.photos,2);
    const order:Order={id:data.id,merchant:actor.id,destination:data.destination,policy:structuredClone(rules),
        items:[data.item],openedAt:at,resaleOf:original.id,returnRef:ret.id};
    save(state.orders,order.id,order);
    const item:Item={definition,order:order.id,status:'received',revision:1,transfers:[],assignments:[],reports:[],
        originOrder:original.id,originItem:ret.deliveryItem.item,resaleReturn:ret.id,
        identity:ret.identity==='same'?'continued':'fresh'};
    const handoff:Handoff={from:'return:'+ret.id,to:'desk',seal:data.seal,photos:data.photos,
        by:actor.id,at,purpose:'buyer_return'};
    item.intake={seal:data.seal,label:definition.label,weightMg:definition.weightMg,
        appearance:definition.appearance,photos:data.photos,by:actor.id,at};
    item.transfers.push(handoff);
    item.custodian='desk';
    item.revision+=1;
    save(state.seals,data.seal,data.item);
    save(state.items,data.item,item);
    ret.state='relisted';
    ret.relistedAt=at;
    ret.relistedBy=actor.id;
    ret.resaleOrder=order.id;
    ret.revision+=1;
    if (ret.identity==='same') {
        // The original delivered record is now superseded by the resale record.
        source.status='resold';
        source.issue='已经买家退回并沿用原实物身份转售';
    }
    // When the return was found to be a different object, the original delivery
    // record is left untouched: that piece is still recorded with its buyer.
    return {returnNotice:ret,order,item};
}

export function buyerReturnView(state:State,id:string,actor:Actor) {
    const ret=find(state.buyerReturns,id,'buyer_return');
    const order=find(state.orders,ret.order,'order');
    if (actor.role!=='desk'&&!(actor.role==='merchant'&&actor.id===order.merchant)) {
        forbid('只有柜台和原商家可以查阅买家退回记录');
    }
    const source=originalItem(state,ret);
    const certificate=state.certificates[ret.deliveryItem.certificate];
    const receipt=find(state.deliveries,ret.receipt,'delivery');
    const resale=ret.resaleOrder?find(state.orders,ret.resaleOrder,'order'):undefined;
    const resaleItem=resale?find(state.items,resale.items[0],'item'):undefined;
    const resaleCertificate=resaleItem?.certificate?state.certificates[resaleItem.certificate]:undefined;
    const basis:string[]=[];
    basis.push('原签收 '+receipt.id+' 于 '+receipt.at);
    basis.push('退回 '+ret.id+' 由买家 '+ret.buyer+' 于 '+ret.openedAt+' 申请：'+ret.reason);
    if (ret.intake) {
        basis.push('柜台 '+ret.intake.by+' 于 '+ret.intake.at+' 扫码入库，封条 '+ret.intake.seal);
    }
    if (ret.identity==='same') {
        basis.push('核对原封、影像和物理特征后沿用原物身份');
    } else if (ret.identity==='new') {
        basis.push('原封、外观或重量已改动，判为需重新检查的新状态');
    } else if (ret.identity==='unknown'&&ret.quarantineReason) {
        basis.push('无法确认身份，保持隔离：'+ret.quarantineReason);
    } else {
        basis.push('仅登记收到待核对象，尚未认定原物身份');
    }
    if (resale) {
        basis.push('已由新订单 '+resale.id+' 转售给 '+resale.destination+'，须另行核发证书');
    }
    return {
        returnNotice:ret,
        basis,
        original:{order:order.id,buyer:ret.buyer,receipt:receipt.id,waybill:receipt.waybill,
            deliveredAt:receipt.at,item:source.definition,seal:ret.deliveryItem.seal,
            certificate:{id:ret.deliveryItem.certificate,order:certificate.order,item:certificate.item,
                revokedAt:certificate.revokedAt,scope:'原订单交付'}},
        custody:custodyFor(ret),
        duplicateClaim:Object.values(state.buyerReturns).some(row=>row.id!==ret.id&&row.receipt===ret.receipt
            &&row.deliveryItem.item===ret.deliveryItem.item&&row.identity==='same'),
        resale:resale?{order:resale.id,destination:resale.destination,item:resale.items[0],
            identity:resaleItem?.identity,
            certificate:resaleCertificate?{id:resaleCertificate.id,order:resaleCertificate.order,
                report:resaleCertificate.report,issuedAt:resaleCertificate.issuedAt}:undefined}:undefined,
    };
}

export function listBuyerReturns(state:State,actor:Actor,after:string|undefined,limit:number) {
    if (!['desk','merchant'].includes(actor.role)) {
        forbid('仅柜台或商家可查询买家退回');
    }
    const rows=Object.values(state.buyerReturns).filter(row=>{
        const order=state.orders[row.order];
        return actor.role==='desk'||(order&&order.merchant===actor.id);
    }).filter(row=>!after||row.id>after).sort((a,b)=>compare(a.id,b.id)).slice(0,limit+1);
    return {rows:rows.slice(0,limit).map(row=>buyerReturnView(state,row.id,actor)),
        next:rows.length>limit?rows[limit-1].id:null};
}

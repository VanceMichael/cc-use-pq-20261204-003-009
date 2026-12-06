import {
    assertVersion,compare,conflict,distinct,find,forbid,save,
    type Actor,type DeliveryReceipt,type Photo,type State,
} from '../model.js';
import { transfer,usablePhotos } from '../orders/intake.js';
import { activeCertificate,openHolds } from './certificate.js';

interface BackScan {
    item:string;
    seal:string;
    expected:number;
    photos:Photo[];
}

export function rejectPickup(state:State,id:string,scans:BackScan[],reason:string,actor:Actor,at:number) {
    const bill=find(state.waybills,id,'waybill');
    if (bill.carrier!==actor.id) {
        forbid('只有该运单指定承运人可以退交');
    }
    if (bill.acceptedAt!==undefined||bill.rejectedAt!==undefined||bill.at>at) {
        conflict('pickup_state','已正式签收的运单不能按拒收退交');
    }
    const ids=distinct(scans.map(row=>row.item),'duplicate_return','退交实物重复');
    if (ids.length!==bill.items.length||bill.items.some(key=>!ids.includes(key))) {
        conflict('pickup_return_incomplete','整单拒收需核对所有实物');
    }
    for (const scan of scans) {
        const item=find(state.items,scan.item,'item');
        assertVersion(item.revision,scan.expected);
        if (item.status!=='shipped'||item.custodian!=='carrier:'+actor.id
            ||bill.seals[bill.items.indexOf(scan.item)]!==scan.seal) {
            conflict('pickup_item','实物不在对应交接链或封条不符');
        }
        usablePhotos(scan.photos,1);
    }
    bill.rejectedAt=at;
    bill.rejection=reason;
    const receipts=scans.map(scan=>{
        const item=find(state.items,scan.item,'item');
        const result=transfer(item,'desk',scan.seal,scan.photos,'carrier_return',actor,at);
        const document=item.certificate===undefined?undefined:state.certificates[item.certificate];
        if (document&&document.revokedAt===undefined) {
            item.status='certified';
        } else {
            item.status='held';
            item.issue=reason;
        }
        return result;
    });
    return {waybill:bill,receipts};
}

export function confirmDelivery(state:State,id:string,proof:{id:string;recipient:string;seals:string[]},actor:Actor,at:number) {
    const bill=find(state.waybills,id,'waybill');
    if (actor.id!==bill.carrier) {
        forbid('只能签署本承运方的送达回执');
    }
    if (bill.acceptedAt===undefined||bill.rejectedAt!==undefined||bill.acceptedAt>at) {
        conflict('delivery_state','尚未接货或已退交的运单不能确认送达');
    }
    if (proof.recipient!==bill.destination) {
        conflict('wrong_recipient','收件侧与冻结的运单目的方不一致');
    }
    const scanned=distinct(proof.seals,'duplicate_seal','送达扫描重复');
    if (scanned.length!==bill.seals.length||bill.seals.some(seal=>!scanned.includes(seal))) {
        conflict('delivery_scans','送达扫描未覆盖整单实物');
    }
    if (Object.values(state.deliveries).some(receipt=>receipt.waybill===bill.id)) {
        conflict('already_delivered','此运单已确认送达');
    }
    const entries=bill.items.map((key,i)=>{
        const item=find(state.items,key,'item');
        const certificate=activeCertificate(state,item);
        if (certificate.id!==bill.certificates[i]||item.custodian!=='carrier:'+actor.id||openHolds(state,key).length) {
            conflict('delivery_hold','运单至少一项已不允许送达');
        }
        return {item:key,seal:bill.seals[i],certificate:certificate.id};
    });
    const receipt:DeliveryReceipt={id:proof.id,waybill:id,carrier:actor.id,recipient:proof.recipient,at,items:entries};
    for (const entry of entries) {
        // The signed piece leaves the carrier chain for the recipient named on the
        // receipt. Custody and status change here, at the witnessed delivery.
        const item=find(state.items,entry.item,'item');
        item.transfers.push({from:item.custodian??'carrier:'+actor.id,to:'buyer:'+proof.recipient,
            seal:entry.seal,photos:[],by:actor.id,at,purpose:'delivered'});
        item.custodian='buyer:'+proof.recipient;
        item.status='delivered';
        item.revision+=1;
    }
    return save(state.deliveries,proof.id,receipt);
}

export function carrierDesk(state:State,actor:Actor,after:string|undefined,limit:number) {
    const bills=Object.values(state.waybills).filter(bill=>actor.id===bill.carrier&&(!after||bill.id>after))
        .sort((a,b)=>compare(a.id,b.id)).slice(0,limit+1);
    const receipts=new Map(Object.values(state.deliveries).map(row=>[row.waybill,row]));
    const rows=bills.slice(0,limit).map(bill=>{
        const receipt=receipts.get(bill.id);
        const stopped=bill.items.some(key=>{
            const item=find(state.items,key,'item');
            const valid=item.certificate&&state.certificates[item.certificate]?.revokedAt===undefined;
            return !valid||openHolds(state,key).length>0;
        });
        const next=receipt?'delivered':bill.rejectedAt!==undefined?'returned':stopped?
            'await_desk':bill.acceptedAt===undefined?'accept':'confirm_delivery';
        return {id:bill.id,at:bill.at,recipient:bill.destination,count:bill.items.length,next,delivery:receipt?.id};
    });
    return {waybills:rows,next:bills.length>limit?rows.at(-1)?.id:null};
}

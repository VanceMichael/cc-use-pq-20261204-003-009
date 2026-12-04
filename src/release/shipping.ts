import {
    assertVersion,conflict,distinct,find,forbid,invalid,save,
    type Actor,type Item,type Photo,type State,type Waybill,
} from '../model.js';
import { transfer,usablePhotos } from '../orders/intake.js';
import { activeCertificate,openHolds } from './certificate.js';

interface Piece {
    item:string;
    expected:number;
    seal:string;
    photos:Photo[];
}

export function papersForDispatch(state:State,item:Item,seal?:string) {
    const id=item.definition.id;
    if (item.status!=='certified'||item.custodian!=='desk') {
        conflict('release_state','出库需要柜台保管且有现行证书的货品');
    }
    if (openHolds(state,id).length) {
        conflict('active_hold','货品处于复核冻结');
    }
    if (seal!==undefined&&item.intake?.seal!==seal) {
        conflict('seal_mismatch','出库扫描封条与原始封样不一致');
    }
    return activeCertificate(state,item);
}

export function dispatch(state:State,id:string,carrier:string,pieces:Piece[],actor:Actor,at:number) {
    const ids=distinct(pieces.map(row=>row.item),'item_repeated','不能重复发放同一件货品');
    const selected=pieces.map(data=>{
        const item=find(state.items,data.item,'item');
        assertVersion(item.revision,data.expected);
        usablePhotos(data.photos,1);
        return {data,item,certificate:papersForDispatch(state,item,data.seal),
            destination:find(state.orders,item.order,'order').destination};
    });
    const destination=selected[0].destination;
    if (selected.some(row=>row.destination!==destination)) {
        invalid('destination','同一个运单只支持送往同一个目的地');
    }
    const waybill:Waybill={id,carrier,items:ids,certificates:selected.map(row=>row.certificate.id),
        seals:selected.map(row=>row.data.seal),destination,at};
    save(state.waybills,id,waybill);
    for (const row of selected) {
        transfer(row.item,'carrier:'+carrier,row.data.seal,row.data.photos,'released',actor,at);
        row.item.status='shipped';
    }
    return waybill;
}

export function accept(state:State,id:string,seals:string[],actor:Actor,at:number) {
    const row=find(state.waybills,id,'waybill');
    if (row.carrier!==actor.id) {
        forbid('承运人不同于柜台选择');
    }
    if (row.acceptedAt!==undefined||row.rejectedAt!==undefined||row.at>at) {
        conflict('waybill_state','运单已接收或业务时间无效');
    }
    if (distinct(seals,'seals_repeated','扫描封条重复').length!==row.seals.length
        || row.seals.some(seal=>!seals.includes(seal))) {
        conflict('waybill_seals','承运扫描不覆盖运单的全部封条');
    }
    for (const [i,id] of row.items.entries()) {
        const item=find(state.items,id,'item');
        if (item.status!=='shipped'||item.custodian!=='carrier:'+actor.id||item.certificate!==row.certificates[i]) {
            conflict('release_changed','运单中的实物状态已变更');
        }
        activeCertificate(state,item);
        if (openHolds(state,id).length) {
            conflict('active_hold','承运确认时出现冻结');
        }
    }
    row.acceptedAt=at;
    row.acceptedBy=actor.id;
    return row;
}

export function waybillView(state:State,id:string,actor:Actor) {
    const row=find(state.waybills,id,'waybill');
    if (actor.role!=='desk'&&(actor.role!=='carrier'||actor.id!==row.carrier)) {
        forbid('只有柜台和指定承运人可查阅该运单');
    }
    return {waybill:row,delivery:Object.values(state.deliveries).find(proof=>proof.waybill===id),certificates:row.certificates.map(key=>{
        const document=find(state.certificates,key,'certificate');
        return {id:key,active:document.revokedAt===undefined};
    })};
}

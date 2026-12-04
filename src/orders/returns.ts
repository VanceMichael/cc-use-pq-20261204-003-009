import {
    assertVersion,compare,conflict,find,forbid,save,
    type Actor,type Photo,type State,
} from '../model.js';
import { transfer,usablePhotos } from './intake.js';

export interface ReturnNotice {
    id:string;
    item:string;
    order:string;
    cause:string;
    seal:string;
    photos:Photo[];
    createdBy:string;
    createdAt:number;
    acknowledgedAt?:number;
    acknowledgedBy?:string;
}

export function openReturnNotice(state:State,id:string,expected:number,notice:string,seal:string,photos:Photo[],
    cause:string,actor:Actor,at:number) {
    const item=find(state.items,id,'item');
    const order=find(state.orders,item.order,'order');
    assertVersion(item.revision,expected);
    if (!['held','received'].includes(item.status)||item.custodian!=='desk') {
        conflict('return_state','只有已归柜台的待退物件才能开具退回凭据');
    }
    if (Object.values(state.returns).some(row=>row.item===id&&!row.acknowledgedAt)) {
        conflict('return_notice_open','已存在等待商家确认的退回通知');
    }
    if (Object.values(state.holds).some(row=>row.item===id&&row.resolvedAt===undefined)) {
        conflict('return_hold','未核对的盘点或争议仍在冻结');
    }
    if (item.intake?.seal!==seal) {
        conflict('return_seal','退回凭据与实物封条不符');
    }
    usablePhotos(photos,1);
    item.revision+=1;
    const result:ReturnNotice={id:notice,item:id,order:order.id,cause,seal,photos,createdBy:actor.id,createdAt:at};
    return save(state.returns,notice,result);
}

export function completeReturn(state:State,id:string,expected:number,seal:string,photos:Photo[],
    actor:Actor,at:number) {
    const result=find(state.returns,id,'return');
    const item=find(state.items,result.item,'item');
    const order=find(state.orders,result.order,'order');
    assertVersion(item.revision,expected);
    if (actor.id!==order.merchant) {
        forbid('只有原商家可以签收退回物品');
    }
    if (result.acknowledgedAt!==undefined||item.custodian!=='desk'||result.seal!==seal||at<result.createdAt
        ||!['held','received'].includes(item.status)) {
        conflict('return_receipt','退回的状态、封条或时间不符');
    }
    if (Object.values(state.holds).some(row=>row.item===result.item&&row.resolvedAt===undefined)) {
        conflict('return_hold','发现新的冻结，暂不允许取走');
    }
    const handoff=transfer(item,'merchant:'+actor.id,seal,photos,'return',actor,at);
    item.status='returned';
    item.issue=result.cause;
    result.acknowledgedAt=at;
    result.acknowledgedBy=actor.id;
    return {result,handoff};
}

export function pendingReturns(state:State,actor:Actor,includeClosed:boolean) {
    return Object.values(state.returns).filter(row=>actor.role==='desk'||state.orders[row.order].merchant===actor.id)
        .filter(row=>includeClosed||row.acknowledgedAt===undefined)
        .sort((a,b)=>a.createdAt-b.createdAt||compare(a.id,b.id)).map(row=>({
            ...row,revision:state.items[row.item].revision,custodian:state.items[row.item].custodian,
        }));
}

import {
    assertVersion, compare, conflict, distinct, find, forbid, invalid, save,
    type Actor,type Declared,type Handoff,type Intake,type Item,type Order,type Photo,type State,
} from '../model.js';

export function registerOrder(state:State,data:{id:string;destination:string;policy:string;items:Declared[]},actor:Actor,at:number) {
    const seller=find(state.merchants,actor.id,'merchant');
    const rules=find(state.policies,data.policy,'policy');
    distinct(data.items.map(row=>row.id),'duplicate_item','订单内实物编号重复');
    distinct(data.items.map(row=>row.label),'duplicate_label','订单内的商品标签重复');
    const allowed=data.items.every(item=>seller.allowed.includes(item.material));
    if (!allowed) {
        forbid('商家未登记相应材料品类');
    }
    for (const item of data.items) {
        if (Object.hasOwn(state.items,item.id)) {
            conflict('existing_item','实物已属于其他订单');
        }
    }
    const order:Order={
        id:data.id,merchant:actor.id,destination:data.destination,
        policy:structuredClone(rules),items:data.items.map(row=>row.id),openedAt:at,
    };
    save(state.orders,order.id,order);
    for (const definition of data.items) {
        save(state.items,definition.id,{
            definition,order:order.id,status:'expected',revision:1,transfers:[],assignments:[],reports:[],
        });
    }
    return order;
}

export function authorization(state:State,item:Item,actor:Actor) {
    const order=find(state.orders,item.order,'order');
    if (actor.role==='merchant' && order.merchant!==actor.id) {
        forbid('不能读取或处理其他商家的订单');
    }
    if (actor.role==='lab' && !item.assignments.some(id=>state.assignments[id].lab===actor.id)) {
        forbid('机构没有处理过此实物');
    }
    if (actor.role==='carrier' && !Object.values(state.waybills).some(row=>row.carrier===actor.id && row.items.includes(item.definition.id))) {
        forbid('承运人未被分配这件实物');
    }
    return order;
}

export function usablePhotos(photos:Photo[],minimum:number) {
    distinct(photos.map(row=>row.id),'duplicate_photo_id','影像编号重复');
    distinct(photos.map(row=>row.digest),'duplicated_image','同一影像不能作为独立凭据');
    if (photos.length<minimum) {
        invalid('photos_required','该操作需要不同视角的影像依据');
    }
}

export function transfer(item:Item,to:string,seal:string,photos:Photo[],purpose:Handoff['purpose'],actor:Actor,at:number) {
    const latest=item.transfers.at(-1);
    if (latest && latest.at>at) {
        conflict('handoff_time','交接时间早于最近一条事实');
    }
    if (item.intake && item.intake.seal!==seal) {
        conflict('seal_mismatch','实物封条与入仓记录不符');
    }
    usablePhotos(photos,1);
    const row:Handoff={from:item.custodian??'merchant',to,seal,photos,by:actor.id,at,purpose};
    item.transfers.push(row);
    item.custodian=to;
    item.revision+=1;
    return row;
}

export function intake(state:State,id:string,expected:number,data:Omit<Intake,'by'|'at'>,actor:Actor,at:number) {
    const item=find(state.items,id,'item');
    assertVersion(item.revision,expected);
    if (item.status!=='expected') {
        conflict('duplicate_arrival','实物已入仓或已经取消');
    }
    if (item.definition.label!==data.label) {
        invalid('label_mismatch','实物标签与送检单不一致');
    }
    if (data.appearance!==item.definition.appearance) {
        invalid('appearance_mismatch','入仓外观与商家声明不一致，请核对原件');
    }
    usablePhotos(data.photos,2);
    save(state.seals,data.seal,id);
    const row=transfer(item,'desk',data.seal,data.photos,'received',actor,at);
    item.intake={...data,by:actor.id,at};
    item.status='received';
    return {item,receipt:row};
}

export function orderView(state:State,id:string,actor:Actor) {
    const order=find(state.orders,id,'order');
    const merchant=actor.role==='merchant' && actor.id===order.merchant;
    if (!merchant && actor.role!=='desk') {
        forbid('该订单只供送检商家与柜台使用');
    }
    const items=order.items.map(id=>{
        const item=find(state.items,id,'item');
        return {id,status:item.status,revision:item.revision,issue:item.issue,certificate:item.certificate};
    });
    const counts:Partial<Record<Item['status'],number>>={};
    for (const item of items) {
        counts[item.status]=(counts[item.status]??0)+1;
    }
    return {order,items,counts};
}

export function listOrders(state:State,actor:Actor,after:string|undefined,limit:number) {
    if (!['merchant','desk'].includes(actor.role)) {
        forbid('仅柜台或商家可查询订单列表');
    }
    const rows=Object.values(state.orders).filter(row=>actor.role==='desk'||row.merchant===actor.id)
        .filter(row=>!after||row.id>after).sort((a,b)=>compare(a.id,b.id)).slice(0,limit+1);
    return {orders:rows.slice(0,limit).map(row=>orderView(state,row.id,actor)),
        next:rows.length>limit?rows[limit-1].id:null};
}

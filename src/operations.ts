import { compare,find,type State } from './model.js';
import { openHolds } from './release/certificate.js';

function parts(state:State,id:string,now:number) {
    const order=find(state.orders,id,'order');
    const items=order.items.map(key=>{
        const item=find(state.items,key,'item');
        return {key,item,holds:openHolds(state,key),cert:item.certificate?state.certificates[item.certificate]:undefined};
    });
    const actions=items.flatMap(({key,item,cert,holds})=>{
        const labId=item.assignments.at(-1);
        const latest=labId?state.assignments[labId]:undefined;
        const incident=Object.values(state.incidents).find(row=>row.item===key&&row.state!=='closed');
        const bill=Object.values(state.waybills).find(row=>row.items.includes(key)&&row.rejectedAt===undefined);
        const receipt=bill?Object.values(state.deliveries).find(row=>row.waybill===bill.id):undefined;
        const rows:{item:string;action:string;source?:string;since:number}[]=[];
        if (cert?.revokedAt!==undefined&&bill){
            rows.push({item:key,action:receipt?'review_delivered':'stop_unconfirmed_delivery',source:cert.id,since:cert.revokedAt});
        }
        if (incident) {
            rows.push({item:key,action:incident.state==='reported'?'collect_incident_sample':'adjudicate_returned_sample',
                source:incident.id,since:incident.observedAt});
        }
        for (const hold of holds) {
            rows.push({item:key,action:'resolve_hold',source:hold.id,since:hold.openedAt});
        }
        if (latest&&['created','working'].includes(latest.state)&&latest.due<=now&&!incident) {
            rows.push({item:key,action:latest.state==='created'?'replace_unclaimed_assignment':'contact_lab',
                source:latest.id,since:latest.due});
        }
        if (!rows.length&&item.status==='held'&&item.custodian==='desk') {
            rows.push({item:key,action:'evaluate_return',source:item.reports.at(-1),since:item.transfers.at(-1)!.at});
        }
        const buyerReturn=Object.values(state.buyerReturns).find(row=>row.order===order.id
            &&row.deliveryItem.item===key&&!['relisted','declined'].includes(row.state));
        if (buyerReturn) {
            const action=buyerReturn.state==='announced'?'receive_buyer_return'
                :buyerReturn.state==='received'?'verify_buyer_return'
                :buyerReturn.state==='quarantined'?'adjudicate_quarantined_return':'relist_return';
            rows.push({item:key,action,source:buyerReturn.id,since:buyerReturn.openedAt});
        }
        return rows;
    });
    return {order,items,actions};
}

export function orderHealth(state:State,id:string,now:number) {
    const {order,items,actions}=parts(state,id,now);
    const lookup=new Set(order.items);
    const activeWaybills=Object.values(state.waybills).filter(row=>row.rejectedAt===undefined&&row.items.some(key=>lookup.has(key)));
    const delivered=Object.values(state.deliveries).flatMap(row=>row.items.filter(entry=>lookup.has(entry.item)));
    const returned=items.filter(value=>value.item.status==='returned').map(value=>value.key);
    const incidents=actions.sort((a,b)=>a.since-b.since||compare(a.item,b.item)||compare(a.action,b.action));
    return {
        order:id,
        merchant:order.merchant,
        openedAt:order.openedAt,
        items:items.length,
        delivered:delivered.map(row=>row.item).sort(compare),
        returned,
        dispatched:activeWaybills.flatMap(row=>row.items.filter(key=>lookup.has(key))).sort(compare),
        complete:delivered.length+returned.length===items.length&&!incidents.length,
        actions:incidents,
    };
}

export function operations(state:State,at:number,after:string|undefined,limit:number) {
    const results=Object.values(state.orders).filter(order=>!after||order.id>after)
        .sort((a,b)=>compare(a.id,b.id)).flatMap(order=>{
            const row=orderHealth(state,order.id,at);
            return row.actions.length?[row]:[];
        });
    return {results:results.slice(0,limit),next:results.length>limit?results[limit-1].order:null,
        issueOrders:results.length};
}

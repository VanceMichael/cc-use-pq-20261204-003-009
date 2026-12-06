import {
    compare,find,forbid,type Actor,type Item,type State,
} from '../model.js';
import { authorization } from './intake.js';
import { openHolds } from '../release/certificate.js';
import { labOptions } from '../lab/dispatch.js';

function findings(state:State,item:Item) {
    return item.reports.map(id=>find(state.reports,id,'report'));
}

export function trace(state:State,id:string,actor:Actor) {
    const item=find(state.items,id,'item');
    const order=authorization(state,item,actor);
    if (actor.role==='carrier') {
        return {id,status:item.status,serial:item.intake?.seal,revision:item.revision,certificate:item.certificate};
    }
    if (actor.role==='lab') {
        return {id,definition:item.definition,serial:item.intake?.seal,status:item.status,revision:item.revision,
            reports:findings(state,item).filter(report=>report.lab===actor.id)};
    }
    return {item,order:{id:order.id,merchant:order.merchant,policy:order.policy.id},
        reports:findings(state,item),assignments:item.assignments.map(key=>state.assignments[key]),
        holds:Object.values(state.holds).filter(row=>row.item===id)};
}

function pending(state:State,item:Item,at:number) {
    const id=item.definition.id;
    const holds=openHolds(state,id);
    switch(item.status) {
        case 'expected':
            return {next:'receive',reason:'waiting_for_item',ids:[]};
        case 'received': {
            const rows=labOptions(state,item,at);
            return {next:'allocate_lab',reason:rows.some(row=>!row.blockers.length)?'available':'no_eligible_lab',ids:[]};
        }
        case 'assigned': {
            const assignment=find(state.assignments,item.assignments.at(-1)!,'assignment');
            if (assignment.state==='created') {
                return {next:at>=assignment.due?'cancel_assignment':'submit_seal',
                    reason:at>=assignment.due?'assignment_overdue':'not_handed_to_lab',ids:[assignment.id]};
            }
            return {next:'wait_for_report',reason:at>=assignment.due?'late_report':'waiting_for_lab',ids:[assignment.id]};
        }
        case 'inspected':
            return item.custodian==='desk' ? (holds.length?{next:'review',reason:'hold',ids:holds.map(h=>h.id)}
                :{next:'issue_certificate',reason:'report_passed',ids:item.reports.slice(-1)})
                :{next:'await_lab_return',reason:'lab_has_item',ids:item.reports.slice(-1)};
        case 'held':
            return item.custodian==='desk' ? {next:'return_or_review',reason:item.issue??'report_hold',ids:holds.map(h=>h.id)}
                :{next:'await_lab_return',reason:'lab_has_item',ids:item.reports.slice(-1)};
        case 'certified':
            return holds.length?{next:'review',reason:'hold',ids:holds.map(row=>row.id)}
                :{next:'dispatch',reason:'active_certificate',ids:item.certificate?[item.certificate]:[]};
        case 'shipped': {
            const waybill=Object.values(state.waybills).find(row=>row.rejectedAt===undefined&&row.items.includes(id));
            const certificate=item.certificate&&state.certificates[item.certificate];
            const problem=holds.length||!certificate||certificate.revokedAt!==undefined;
            return {next:waybill?.acceptedAt!==undefined?'shipped_history':problem?'review':'await_carrier',
                reason:problem?'shipment_attention':'released',ids:waybill?[waybill.id]:[]};
        }
        case 'returned':
            return {next:'closed',reason:'returned_to_merchant',ids:[]};
        case 'delivered':
            return {next:'buyer_hold',reason:'delivered_to_buyer',ids:[]};
        case 'buyer_return':
            return {next:'verify_buyer_return',reason:'buyer_return_at_desk',ids:[]};
        case 'resold':
            return {next:'closed',reason:'resold_to_new_buyer',ids:[]};
    }
}

export function deskQueue(state:State,actor:Actor,at:number,stage?:string) {
    if (actor.role!=='desk') {
        forbid('只允许柜台查看所有实物的分段待办');
    }
    const ordered=Object.values(state.items).map(item=>{
        const order=find(state.orders,item.order,'order');
        const position=pending(state,item,at);
        return {id:item.definition.id,order:order.id,merchant:order.merchant,status:item.status,revision:item.revision,
            waitingSince:item.transfers.at(-1)?.at??order.openedAt,...position};
    }).filter(row=>!stage||row.next===stage).sort((a,b)=>a.waitingSince-b.waitingSince||compare(a.id,b.id));
    return {items:ordered,totals:ordered.reduce<Record<string,number>>((all,row)=>{
        all[row.next]=(all[row.next]??0)+1;
        return all;
    },{})};
}

import {
    assertVersion,compare,conflict,distinct,find,forbid,invalid,save,within,
    type Actor,type Assignment,type Item,type Lab,type Merchant,type Policy,type State,
} from '../model.js';
import { transfer } from '../orders/intake.js';
import type { Photo } from '../model.js';

export function registerMerchant(state:State,merchant:Merchant) {
    distinct(merchant.allowed,'material','商家品类重复');
    return save(state.merchants,merchant.id,merchant);
}

export function registerPolicy(state:State,policy:Policy) {
    distinct(policy.required,'check','检查项重复');
    if (!['identity','material','weight'].every(check=>policy.required.includes(check as Policy['required'][number]))) {
        invalid('mandatory_checks','规则须包括身份、材质和重量检查');
    }
    return save(state.policies,policy.id,policy);
}

export function registerLab(state:State,lab:Lab) {
    distinct(lab.materials,'lab_material','机构材料范围重复');
    distinct(lab.checks,'lab_checks','机构检查范围重复');
    distinct(lab.excludedMerchants,'lab_merchants','回避商家重复');
    lab.windows.sort((a,b)=>a.start-b.start);
    for (let i=0;i<lab.windows.length;i+=1) {
        const window=lab.windows[i];
        if (window.start>=window.end || (i && lab.windows[i-1].end>window.start)) {
            invalid('lab_windows','机构营业时段无效或互相重叠');
        }
    }
    return save(state.labs,lab.id,lab);
}

function assignedLoad(state:State,lab:string) {
    return Object.values(state.assignments).filter(row=>row.lab===lab &&
        (row.state==='created'||row.state==='working')).length;
}

export function labOptions(state:State,item:Item,at:number) {
    const order=find(state.orders,item.order,'order');
    const deadline=at+order.policy.deadlineMinutes;
    return Object.values(state.labs).map(lab=>{
        const load=assignedLoad(state,lab.id);
        const blockers:string[]=[];
        if (lab.excludedMerchants.includes(order.merchant)) {
            blockers.push('seller_conflict');
        }
        if (!lab.materials.includes(item.definition.material) || !order.policy.required.every(value=>lab.checks.includes(value))) {
            blockers.push('out_of_scope');
        }
        if (!lab.windows.some(window=>within(window,at)&&deadline<=window.end)) {
            blockers.push('no_office_window');
        }
        if (load>=lab.limit) {
            blockers.push('capacity');
        }
        return {lab:lab.id,group:lab.group,load,limit:lab.limit,due:deadline,blockers};
    }).sort((a,b)=>a.load*b.limit-b.load*a.limit||compare(a.lab,b.lab));
}

export function assign(state:State,itemId:string,expected:number,id:string,at:number) {
    const item=find(state.items,itemId,'item');
    assertVersion(item.revision,expected);
    if (item.status!=='received'||item.custodian!=='desk') {
        conflict('assignment_state','实物须在柜台保管并尚未分配');
    }
    if (Object.values(state.returns).some(row=>row.item===itemId&&row.acknowledgedAt===undefined)) {
        conflict('pending_return','已有待商家签收的退回凭据');
    }
    if (Object.values(state.holds).some(row=>row.item===itemId&&row.resolvedAt===undefined)) {
        conflict('active_hold','冻结实物不能送检');
    }
    const selected=labOptions(state,item,at).find(row=>!row.blockers.length);
    if (!selected) {
        conflict('no_lab','无独立且容量充足的检测机构');
    }
    const assignment:Assignment={id,item:itemId,lab:selected.lab,openedAt:at,due:selected.due,state:'created'};
    save(state.assignments,id,assignment);
    item.status='assigned';
    item.assignments.push(id);
    item.revision+=1;
    return assignment;
}

export function cancelAssignment(state:State,id:string,expected:number,at:number) {
    const row=find(state.assignments,id,'assignment');
    const item=find(state.items,row.item,'item');
    assertVersion(item.revision,expected);
    if (row.state!=='created'||item.custodian!=='desk') {
        conflict('assignment_started','已交机构的任务不能按未领取撤销');
    }
    row.state='cancelled';
    row.closedAt=at;
    item.status='received';
    item.revision+=1;
    return {assignment:row,item};
}

export function submitSample(state:State,id:string,expected:number,seal:string,photos:Photo[],actor:Actor,at:number) {
    const row=find(state.assignments,id,'assignment');
    const item=find(state.items,row.item,'item');
    assertVersion(item.revision,expected);
    if (row.state!=='created'||item.custodian!=='desk'||at<row.openedAt||at>=row.due) {
        conflict('assignment_expired','任务已领取、已过截止或柜台没有实物');
    }
    const receipt=transfer(item,'lab:'+row.lab,seal,photos,'submitted',actor,at);
    row.state='working';
    return {assignment:row,receipt};
}

export function returnSample(state:State,id:string,expected:number,seal:string,photos:Photo[],actor:Actor,at:number) {
    const row=find(state.assignments,id,'assignment');
    const item=find(state.items,row.item,'item');
    assertVersion(item.revision,expected);
    if (actor.id!==row.lab) {
        forbid('只有领样机构能确认归还');
    }
    if (row.state!=='completed'||item.custodian!=='lab:'+row.lab||row.closedAt!>at) {
        conflict('not_returnable','检测未完成或实物不在机构保管');
    }
    return transfer(item,'desk',seal,photos,'lab_return',actor,at);
}

export function overdueAssignments(state:State,at:number) {
    return Object.values(state.assignments).filter(row=>row.due<=at &&
        (row.state==='working'||row.state==='created')).sort((a,b)=>a.due-b.due||compare(a.id,b.id))
        .map(row=>({id:row.id,item:row.item,lab:row.lab,minutesLate:at-row.due,
            next:row.state==='created'?'cancel_or_reschedule':'confirm_physical_return'}));
}

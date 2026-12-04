import {
    compare,conflict,find,forbid,save,
    type Actor,type Item,type State,
} from '../model.js';

type Kind='lab_delay'|'returned_to_desk'|'inspection_failed'|'certificate_ready'|'certificate_revoked'|'dispatch'|'merchant_return';
export interface Briefing {
    id:string;
    item:string;
    merchant:string;
    kind:Kind;
    basis:string;
    itemRevision:number;
    text:string;
    generatedAt:number;
    generatedBy:string;
    acknowledgedAt?:number;
    notes?:string;
}

function fact(state:State,item:Item,kind:Kind,at:number) {
    const latest=item.assignments.at(-1);
    const job=latest?state.assignments[latest]:undefined;
    const lastReport=item.reports.at(-1);
    const report=lastReport?state.reports[lastReport]:undefined;
    const certificate=item.certificate?state.certificates[item.certificate]:undefined;
    const active=Object.values(state.waybills).find(row=>row.items.includes(item.definition.id)&&row.rejectedAt===undefined);
    const returned=Object.values(state.returns).find(row=>row.item===item.definition.id&&row.acknowledgedAt===undefined);
    switch(kind) {
        case 'lab_delay':
            return job&&(job.state==='created'||job.state==='working')&&job.due<=at
                ?{basis:job.id,text:'检测已超过预计时限，仍在核对。'}:undefined;
        case 'returned_to_desk': {
            const transfer=item.transfers.at(-1);
            return transfer?.to==='desk'&&transfer.purpose==='lab_return'
                ?{basis:(job?.id??'unknown')+'-'+transfer.at,text:'检测实物已归柜台，等待核对报告。'}:undefined;
        }
        case 'inspection_failed':
            return report&&!report.conforms?{basis:report.id,text:'检测结果未能通过当前订单的全部必检要求。'}:undefined;
        case 'certificate_ready':
            return certificate&&certificate.revokedAt===undefined
                ?{basis:certificate.id,text:'本件证书已签发，可查看对应的检验凭据。'}:undefined;
        case 'certificate_revoked':
            return certificate&&certificate.revokedAt!==undefined
                ?{basis:certificate.id,text:'该证书已撤销，请以当前实际状态为准。'}:undefined;
        case 'dispatch':
            return active?{basis:active.id,text:'本件已列入出库运单，承运状态以扫描回执为准。'}:undefined;
        case 'merchant_return':
            return returned?{basis:returned.id,text:'本件请按退回通知与柜台核对原封条。'}:undefined;
    }
}

export const kinds:Kind[]=['lab_delay','returned_to_desk','inspection_failed','certificate_ready',
    'certificate_revoked','dispatch','merchant_return'];

export function makeBriefing(state:State,id:string,kind:Kind,key:string,actor:Actor,at:number) {
    const item=find(state.items,id,'item');
    const order=find(state.orders,item.order,'order');
    const result=fact(state,item,kind,at);
    if (!result) {
        conflict('briefing_basis','当前资料不足以发出这种通知');
    }
    if (Object.values(state.briefings).some(row=>
        row.item===id&&row.kind===kind&&row.basis===result.basis)) {
        conflict('briefing_already_sent','同一事实的该类通知已生成');
    }
    const row:Briefing={id:key,item:id,merchant:order.merchant,kind,basis:result.basis,
        itemRevision:item.revision,text:result.text,generatedAt:at,generatedBy:actor.id};
    return save(state.briefings,key,row);
}

export function acknowledgeBriefing(state:State,id:string,actor:Actor,note:string,at:number) {
    const row=find(state.briefings,id,'briefing');
    if (row.merchant!==actor.id) {
        forbid('通知仅供对应商家确认');
    }
    if (row.acknowledgedAt!==undefined||row.generatedAt>at) {
        conflict('briefing_acked','通知已签收或尚未生成');
    }
    row.acknowledgedAt=at;
    row.notes=note;
    return row;
}

export function merchantBriefings(state:State,actor:Actor,after:string|undefined,limit:number,onlyOpen:boolean,at:number) {
    const result=Object.values(state.briefings).filter(row=>actor.role==='desk'||row.merchant===actor.id)
        .filter(row=>(!after||row.id>after)&&(!onlyOpen||row.acknowledgedAt===undefined))
        .sort((a,b)=>compare(a.id,b.id)).slice(0,limit+1);
    const rows=result.slice(0,limit).map(row=>{
        const item=find(state.items,row.item,'item');
        const current=fact(state,item,row.kind,at);
        return {...row,current:current?.basis===row.basis};
    });
    return {rows,next:result.length>limit?rows.at(-1)?.id:null};
}

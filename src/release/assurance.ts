import {
    compare,find,forbid,invalid,type Actor,type Item,type State,type Waybill,
} from '../model.js';
import { fingerprint } from '../store/journal.js';
import { openHolds } from './certificate.js';

type Cause='no_report'|'not_conforming'|'material'|'weight'|'chain'|'stopped'|'revoked'|'certificate'|'delivery';

function unique(values:Cause[]) {
    return [...new Set(values)];
}

function checkReport(state:State,item:Item,certificate:string) {
    const cert=find(state.certificates,certificate,'certificate');
    const report=state.reports[cert.report];
    const order=find(state.orders,item.order,'order');
    const issue:Cause[]=[];
    if (!report) {
        return ['no_report' as const];
    }
    const job=state.assignments[report.assignment];
    const intake=item.intake;
    const back=item.transfers.find(row=>row.purpose==='lab_return'&&row.at>=report.at&&row.from==='lab:'+report.lab);
    if (!intake||!job||job.item!==item.definition.id||job.reported!==report.id||job.lab!==report.lab
        ||report.item!==item.definition.id||report.seal!==intake.seal||!back||cert.issuedAt<back.at) {
        issue.push('chain');
    } else if (fingerprint({intake,report,received:back})!==cert.evidenceDigest) {
        // Older transfers can share a timestamp. The digest, not the timestamp alone,
        // identifies which physical return the signature bound.
        const matches=item.transfers.some(row=>row.purpose==='lab_return'&&row.from==='lab:'+report.lab&&
            row.at>=report.at&&row.at<=cert.issuedAt&&fingerprint({intake,report,received:row})===cert.evidenceDigest);
        if (!matches) {
            issue.push('certificate');
        }
    }
    if (!report.conforms||report.reasons.length) {
        issue.push('not_conforming');
    }
    if (cert.policy!==order.policy.id||cert.serial!==intake?.seal||cert.item!==item.definition.id||cert.order!==order.id) {
        issue.push('certificate');
    }
    if (cert.material!==report.identifiedMaterial||item.definition.material!==cert.material) {
        issue.push('material');
    }
    if (cert.weightMg!==report.measuredMg||Math.abs(cert.weightMg-item.definition.weightMg)>order.policy.toleranceMg) {
        issue.push('weight');
    }
    return issue;
}

function chainAt(item:Item,bill:Waybill,expected:string) {
    // A rejected handoff remains historical when the same object is sent again.
    let owner:string|undefined;
    for (const row of item.transfers) {
        if (row.at>bill.at) {
            break;
        }
        if (row.seal!==expected||(owner&&row.from!==owner)) {
            return false;
        }
        owner=row.to;
        if (row.purpose==='released'&&row.at===bill.at&&owner==='carrier:'+bill.carrier) {
            return true;
        }
    }
    return false;
}

function releaseHistory(state:State,bill:Waybill) {
    const delivery=Object.values(state.deliveries).find(row=>row.waybill===bill.id);
    const pieces=bill.items.map((key,i)=>{
        const item=find(state.items,key,'item');
        const id=bill.certificates[i];
        const cert=state.certificates[id];
        const issues:Cause[]=cert?checkReport(state,item,id):['certificate'];
        if (!chainAt(item,bill,bill.seals[i])) {
            issues.push('chain');
        }
        if (openHolds(state,key).length) {
            issues.push('stopped');
        }
        if (cert?.revokedAt!==undefined) {
            issues.push('revoked');
        }
        if (delivery&&!delivery.items.some(row=>row.item===key&&row.seal===bill.seals[i]&&row.certificate===id)) {
            issues.push('delivery');
        }
        return {item:key,seal:bill.seals[i],certificate:id,issues:unique(issues)};
    });
    return {waybill:bill,delivery,pieces,attention:pieces.some(r=>r.issues.length)};
}

export function dispatchProof(state:State,id:string,actor:Actor) {
    const bill=find(state.waybills,id,'waybill');
    if (actor.role==='carrier'&&actor.id!==bill.carrier) {
        forbid('不能读取其他承运方的交接证明');
    }
    return releaseHistory(state,bill);
}

export function reviewShipments(state:State,from:number,to:number) {
    if (from>=to||to-from>31*1440) {
        invalid('span','出库复查区间必须大于零并不超过 31 天');
    }
    const rows=Object.values(state.waybills).filter(bill=>from<=bill.at&&bill.at<to)
        .map(bill=>releaseHistory(state,bill)).sort((a,b)=>a.waybill.at-b.waybill.at||compare(a.waybill.id,b.waybill.id));
    const totals={dispatched:rows.length,rejected:0,delivered:0,active:0,attention:0};
    for (const row of rows) {
        if (row.waybill.rejectedAt!==undefined) {
            totals.rejected+=1;
        } else if (row.delivery) {
            totals.delivered+=1;
        } else {
            totals.active+=1;
        }
        totals.attention+=Number(row.attention);
    }
    return {from,to,totals,shipments:rows};
}

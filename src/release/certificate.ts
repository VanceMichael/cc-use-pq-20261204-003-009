import {
    assertVersion,conflict,find,forbid,save,
    type Actor,type Certificate,type Item,type State,
} from '../model.js';
import { authorization } from '../orders/intake.js';
import { fingerprint } from '../store/journal.js';

export function openHolds(state:State,id:string) {
    return Object.values(state.holds).filter(row=>row.item===id&&row.resolvedAt===undefined);
}

export function activeCertificate(state:State,item:Item) {
    if (!item.certificate) {
        conflict('no_certificate','货品没有关联的生效证书');
    }
    const document=find(state.certificates,item.certificate,'certificate');
    if (document.revokedAt!==undefined||document.item!==item.definition.id||document.order!==item.order
        || document.serial!==item.intake?.seal) {
        conflict('inactive_certificate','证书已撤销或无法与实物封条对应');
    }
    return document;
}

export function issue(state:State,id:string,expected:number,serial:string,reportId:string,actor:Actor,at:number) {
    const item=find(state.items,id,'item');
    const order=find(state.orders,item.order,'order');
    assertVersion(item.revision,expected);
    if (item.status!=='inspected'||item.custodian!=='desk'||openHolds(state,id).length) {
        conflict('certificate_state','实物尚未归仓、仍有复核或未通过检查');
    }
    const report=find(state.reports,reportId,'report');
    if (!report.conforms||report.item!==id||reportId!==item.reports.at(-1)||item.intake?.seal!==report.seal) {
        conflict('report_binding','证书只能依据该实物最新合格报告及封条');
    }
    const record:Certificate={id:serial,item:id,order:order.id,serial:report.seal,report:reportId,
        policy:order.policy.id,material:report.identifiedMaterial,weightMg:report.measuredMg,
        evidenceDigest:fingerprint({intake:item.intake,report,received:item.transfers.at(-1)}),issuedAt:at,issuedBy:actor.id};
    save(state.certificates,record.id,record);
    item.certificate=record.id;
    item.status='certified';
    item.revision+=1;
    return record;
}

export function revoke(state:State,id:string,expected:number,reason:string,at:number) {
    const record=find(state.certificates,id,'certificate');
    const item=find(state.items,record.item,'item');
    assertVersion(item.revision,expected);
    if (record.revokedAt!==undefined||item.certificate!==id) {
        conflict('certificate_revoked','证书已撤销或不是当前证书');
    }
    record.revokedAt=at;
    record.revokeReason=reason;
    if (item.status==='certified') {
        item.status='held';
    }
    item.issue=reason;
    item.revision+=1;
    return record;
}

export function certificateView(state:State,id:string,actor:Actor) {
    const record=find(state.certificates,id,'certificate');
    const item=find(state.items,record.item,'item');
    authorization(state,item,actor);
    if (actor.role==='lab'&&state.reports[record.report].lab!==actor.id) {
        forbid('本证书使用另一机构的报告');
    }
    return {certificate:record,effective:record.revokedAt===undefined&&item.certificate===id,
        held:openHolds(state,record.item).length>0,status:item.status};
}

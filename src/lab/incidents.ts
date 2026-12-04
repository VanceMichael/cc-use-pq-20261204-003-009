import {
    assertVersion,compare,conflict,find,forbid,save,
    type Actor,type Incident,type Photo,type State,
} from '../model.js';
import { transfer,usablePhotos } from '../orders/intake.js';
import { openHolds } from '../release/certificate.js';

export function flagIncident(state:State,assignmentId:string,revision:number,request:{
    id:string; category:Incident['category']; reason:string; photos:Photo[];
},actor:Actor,at:number){
    const job=find(state.assignments,assignmentId,'assignment');
    const item=find(state.items,job.item,'item');
    assertVersion(item.revision,revision);
    if (actor.id!==job.lab) {
        forbid('异常登记由领样机构办理');
    }
    if (job.state!=='working'||item.custodian!=='lab:'+actor.id) {
        conflict('incident_state','该任务没有在检的实物');
    }
    if (Object.values(state.incidents).some(row=>row.assignment===job.id&&row.state!=='closed')) {
        conflict('incident_open','本次检测已有未处理的异常');
    }
    usablePhotos(request.photos,2);
    const result:Incident={...request,item:job.item,assignment:job.id,observedAt:at,by:actor.id,state:'reported'};
    save(state.incidents,result.id,result);
    item.issue=request.reason;
    item.revision+=1;
    return result;
}

export function collectIncidentSample(state:State,id:string,expected:number,seal:string,
    photos:Photo[],actor:Actor,at:number){
    const incident=find(state.incidents,id,'incident');
    const job=find(state.assignments,incident.assignment,'assignment');
    const item=find(state.items,incident.item,'item');
    assertVersion(item.revision,expected);
    if (job.lab!==actor.id) {
        forbid('本机构只能交回自己持有的实物');
    }
    if (incident.state!=='reported'||job.state!=='working'||item.custodian!=='lab:'+actor.id||at<incident.observedAt) {
        conflict('incident_return','实物尚未处于可退样的状态');
    }
    const handoff=transfer(item,'desk',seal,photos,'abort_return',actor,at);
    incident.state='returned';
    incident.returnedAt=at;
    job.state='cancelled';
    job.closedAt=at;
    item.status='held';
    item.issue=incident.reason;
    return {incident,handoff};
}

export function closeIncident(state:State,id:string,expected:number,outcome:'reassign'|'return',
    note:string,at:number){
    const incident=find(state.incidents,id,'incident');
    const item=find(state.items,incident.item,'item');
    assertVersion(item.revision,expected);
    if (incident.state!=='returned'||item.custodian!=='desk'||item.status!=='held'||at<incident.returnedAt!) {
        conflict('incident_unreturned','先核对实物退仓再处理异常');
    }
    if (outcome==='reassign'&&openHolds(state,incident.item).length) {
        conflict('frozen_incident','尚有独立冻结，暂不能重新送检');
    }
    if (outcome==='reassign'&&incident.category==='seal') {
        conflict('seal_incident','封条异常的实物应退回，不能沿用原封样重派');
    }
    incident.state='closed';
    incident.closedAt=at;
    incident.resolution=note;
    if (outcome==='reassign') {
        item.status='received';
        item.issue=undefined;
    }
    item.revision+=1;
    return {incident,item};
}

export function incidentList(state:State,status:Incident['state']|undefined,actor:Actor){
    return Object.values(state.incidents).filter(row=>(actor.role==='desk'||actor.id===row.by)&&(!status||row.state===status))
        .sort((a,b)=>a.observedAt-b.observedAt||compare(a.id,b.id)).map(row=>{
            const item=find(state.items,row.item,'item');
            return {...row,version:item.revision,custodian:item.custodian,
                next:row.state==='reported'?'return_sample':row.state==='returned'?'review_sample':'read_history'};
        });
}

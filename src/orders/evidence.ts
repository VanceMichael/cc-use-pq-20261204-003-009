import {
    compare,find,forbid,type Actor,type Photo,type State,
} from '../model.js';
import { authorization } from './intake.js';

interface Link { role:'intake'|'handoff'|'finding'|'incident'|'inventory'; source:string; name:string; at:number }
interface Seen {
    digest:string;
    caption:string;
    where:Link[];
}

export function evidenceIndex(state:State,id:string,actor:Actor) {
    const item=find(state.items,id,'item');
    authorization(state,item,actor);
    if (actor.role==='carrier') {
        forbid('承运岗仅可读取出库证明和运单');
    }
    const links=new Map<string,Seen>();
    const record=(photos:Photo[],role:Link['role'],source:string,at:number)=>{
        for (const photo of photos) {
            const found=links.get(photo.digest)??{digest:photo.digest,caption:photo.caption,where:[]};
            found.where.push({role,source,name:photo.id,at});
            links.set(photo.digest,found);
        }
    };
    const desk=actor.role!=='lab';
    if (item.intake&&desk) {
        record(item.intake.photos,'intake',item.intake.seal,item.intake.at);
    }
    for (const [index,handoff] of item.transfers.entries()) {
        if ((desk||handoff.from==='lab:'+actor.id||handoff.to==='lab:'+actor.id)&&handoff.purpose!=='received') {
            record(handoff.photos,'handoff',String(index+1),handoff.at);
        }
    }
    for (const key of item.reports) {
        const report=find(state.reports,key,'report');
        if (desk||report.lab===actor.id) {
            for (const finding of report.findings) {
                record(finding.photos,'finding',report.id+'/'+finding.check,report.at);
            }
        }
    }
    for (const entry of Object.values(state.incidents)) {
        if (entry.item===id&&(desk||entry.by===actor.id)) {
            record(entry.photos,'incident',entry.id,entry.observedAt);
        }
    }
    if (actor.role==='desk') {
        for (const entry of Object.values(state.inventory)) {
            for (const scan of entry.scans.filter(scan=>scan.item===id)) {
                record(scan.photos,'inventory',entry.id,entry.at);
            }
        }
    }
    const rows=[...links.values()].map(row=>({...row,
        where:row.where.sort((a,b)=>a.at-b.at||compare(a.source,b.source))}))
        .sort((a,b)=>a.where[0].at-b.where[0].at||compare(a.digest,b.digest));
    return {item:id,revision:item.revision,
        counts:{distinct:rows.length,appearances:rows.reduce((n,row)=>n+row.where.length,0)},images:rows};
}

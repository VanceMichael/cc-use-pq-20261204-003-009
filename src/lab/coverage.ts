import { checks,compare,find,invalid,type Check,type Report,type State } from '../model.js';

interface Counter {
    tested:number; missing:number; passed:number; failed:number; uncertain:number; evidenceShort:number;
}

function counters() {
    return Object.fromEntries(checks.map(key=>[key,{
        tested:0,missing:0,passed:0,failed:0,uncertain:0,evidenceShort:0,
    }])) as Record<Check,Counter>;
}

function count(output:Record<Check,Counter>,report:Report,needed:Check[],minimum:number) {
    const findings=new Map(report.findings.map(finding=>[finding.check,finding]));
    for (const check of needed) {
        const row=output[check];
        const finding=findings.get(check);
        if (!finding) {
            row.missing+=1;
            continue;
        }
        row.tested+=1;
        if (finding.outcome==='pass') {
            row.passed+=1;
        } else if (finding.outcome==='fail') {
            row.failed+=1;
        } else {
            row.uncertain+=1;
        }
        if (new Set(finding.photos.map(photo=>photo.digest)).size<minimum) {
            row.evidenceShort+=1;
        }
    }
}

export function reportCoverage(state:State,from:number,to:number,scope?:string) {
    if (from>=to||to-from>31*1440) {
        invalid('coverage_range','报告覆盖区间须大于零，不超过 31 天');
    }
    if (scope) {
        find(state.labs,scope,'lab');
    }
    interface Group {lab:string; policy:string; samples:number; qualified:number; late:number; checks:Record<Check,Counter>}
    const groups=new Map<string,Group>();
    const faults: {id:string; reasons:string[]}[]=[];
    for (const report of Object.values(state.reports)) {
        if (report.at<from||report.at>=to||(scope&&report.lab!==scope)) {
            continue;
        }
        const item=find(state.items,report.item,'item');
        const order=find(state.orders,item.order,'order');
        const assignment=find(state.assignments,report.assignment,'assignment');
        const key=report.lab+'/'+order.policy.id;
        const group=groups.get(key)??{lab:report.lab,policy:order.policy.id,samples:0,qualified:0,late:0,checks:counters()};
        group.samples+=1;
        group.qualified+=Number(report.conforms);
        group.late+=Number(report.at>assignment.due);
        count(group.checks,report,order.policy.required,order.policy.evidencePerFinding);
        groups.set(key,group);
        if (report.reasons.length) {
            faults.push({id:report.id,reasons:report.reasons});
        }
    }
    const rows=[...groups.values()].sort((a,b)=>compare(a.lab,b.lab)||compare(a.policy,b.policy));
    return {from,to,groups:rows,failedReports:faults.sort((a,b)=>compare(a.id,b.id)),
        reported:rows.reduce((total,row)=>total+row.samples,0),
        conforming:rows.reduce((total,row)=>total+row.qualified,0)};
}

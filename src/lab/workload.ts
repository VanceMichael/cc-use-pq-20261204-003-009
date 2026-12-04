import { compare,find,invalid,type Lab,type State,type Window } from '../model.js';

interface BusySpan {start:number; end:number; work:string}

function activity(state:State,lab:Lab,span:Window) {
    const assigned=Object.values(state.assignments).filter(row=>row.lab===lab.id);
    const busy:BusySpan[]=[];
    const waits=[];
    for (const job of assigned) {
        const item=find(state.items,job.item,'item');
        const start=Math.max(job.openedAt,span.start);
        const end=Math.min(job.closedAt??span.end,span.end);
        if (start<end) {
            busy.push({start,end,work:job.id});
        }
        if (job.state==='completed'&&job.reported&&item.custodian==='lab:'+lab.id) {
            waits.push({assignment:job.id,item:item.definition.id,report:job.reported,since:job.closedAt});
        }
    }
    return {busy,awaitingReturn:waits.sort((a,b)=>a.since!-b.since!||compare(a.assignment,b.assignment))};
}

function usage(lab:Lab,busy:BusySpan[],span:Window) {
    const minutes:number[]=[];
    const edges=new Map<number,number>();
    const bump=(at:number,delta:number)=>edges.set(at,(edges.get(at)??0)+delta);
    for (const group of busy) {
        bump(group.start,1);
        bump(group.end,-1);
    }
    for (const interval of lab.windows) {
        const from=Math.max(interval.start,span.start);
        const to=Math.min(interval.end,span.end);
        if (from<to) {
            minutes.push(to-from);
            bump(from,0);
            bump(to,0);
        }
    }
    bump(span.start,0);
    bump(span.end,0);
    let peak=0;
    let current=0;
    let last:number|undefined;
    let assignmentMinutes=0;
    let fullMinutes=0;
    let outsideMinutes=0;
    for (const at of [...edges.keys()].sort((a,b)=>a-b)) {
        if (last!==undefined) {
            const delta=at-last;
            assignmentMinutes+=delta*current;
            if (current>=lab.limit) {
                fullMinutes+=delta;
            }
            const on=lab.windows.some(window=>window.start<=last!&&last!<window.end);
            if (!on&&current) {
                outsideMinutes+=delta*current;
            }
        }
        current+=edges.get(at)!;
        peak=Math.max(peak,current);
        last=at;
    }
    return {peak,assignmentMinutes,fullMinutes,outsideMinutes,availableMinutes:minutes.reduce((a,b)=>a+b,0)*lab.limit};
}

export function labLoad(state:State,id:string,from:number,to:number,now:number) {
    const lab=find(state.labs,id,'lab');
    if (from>=to||to-from>31*1440||to>now) {
        invalid('load_window','机构复核时间范围须已经发生且不超过 31 天');
    }
    const span={start:from,end:to};
    const {busy,awaitingReturn}=activity(state,lab,span);
    const jobIds=new Set(busy.map(row=>row.work));
    const finished=Object.values(state.assignments).filter(row=>row.lab===id&&row.closedAt!==undefined
        &&from<=row.closedAt&&row.closedAt<to);
    return {
        lab:id,span,capacity:lab.limit,work:[...jobIds].sort(compare),
        counts:{completed:finished.filter(row=>row.state==='completed').length,
            cancelled:finished.filter(row=>row.state==='cancelled').length,
            overdue:finished.filter(row=>row.closedAt!>row.due).length},
        awaitingReturn,utilization:usage(lab,busy,span),
    };
}

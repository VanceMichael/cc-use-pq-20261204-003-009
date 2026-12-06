import { DeskError,checks,invalid,materials,type Actor,type Lab,type Policy,type Role } from '../model.js';
import type { IncomingHttpHeaders } from 'node:http';

export type Input=Record<string,unknown>;
const reserved=new Set(Object.getOwnPropertyNames(Object.prototype));

export function object(value:unknown):Input {
    if (!value||typeof value!=='object'||Array.isArray(value)) {
        invalid('object','请求必须为对象');
    }
    return value as Input;
}

export function text(value:unknown,label:string,max=200) {
    if (typeof value!=='string'||!value.trim()||value.length>max) {
        invalid('text',label+'必须为非空文字，最长 '+max+' 字符');
    }
    return value.trim();
}

export function id(value:unknown) {
    const name=text(value,'业务编号',64);
    if (!/^[a-zA-Z0-9_-]+$/.test(name)||reserved.has(name)) {
        invalid('id','业务编号只可用字母、数字、下划线或连字符');
    }
    return name;
}

export function integer(value:unknown,name:string,min:number,max:number) {
    if (typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max) {
        invalid('integer',name+'超出允许整数范围');
    }
    return value;
}

export function choose<T extends string>(value:unknown,options:readonly T[],label:string):T {
    if (!options.includes(value as T)) {
        invalid('enum',label+'不在允许范围');
    }
    return value as T;
}

export function list<T>(value:unknown,fn:(value:unknown)=>T,min:number,max:number,label:string) {
    if (!Array.isArray(value)||value.length<min||value.length>max) {
        invalid('list',label+'数量超出允许范围');
    }
    return value.map(fn);
}

export function actor(headers:IncomingHttpHeaders):Actor {
    if (!headers['x-inspection-role']||!headers['x-inspection-user']) {
        throw new DeskError(401,'actor','需声明处理岗位和操作员');
    }
    return {id:id(headers['x-inspection-user']),
        role:choose(headers['x-inspection-role'],['merchant','desk','lab','carrier'] as Role[],'岗位')};
}

export function photo(value:unknown) {
    const data=object(value);
    const digest=text(data.digest,'影像 SHA256',64);
    if (!/^[0-9a-f]{64}$/.test(digest)) {
        invalid('digest','影像 SHA256 应为小写 64 位十六进制数字');
    }
    return {id:id(data.id),digest,caption:text(data.caption,'影像角度')};
}

export const photos=(value:unknown)=>list(value,photo,1,12,'影像');
export const revision=(value:unknown)=>integer(value,'当前版本',1,Number.MAX_SAFE_INTEGER);
export const mg=(value:unknown)=>integer(value,'毫克',1,5_000_000);
export const minute=(value:unknown)=>integer(value,'业务时间',1,68_400_000);
export const material=(value:unknown)=>choose(value,materials,'材质');
export const check=(value:unknown)=>choose(value,checks,'检查内容');

export function buyerScan(value:unknown) {
    const data=object(value);
    return {seal:id(data.seal),label:text(data.label,'退回标签',80),
        appearance:text(data.appearance,'退回外观',180),weightMg:mg(data.weightMg),
        features:data.features===undefined?undefined:text(data.features,'可区分特征',500),
        photos:photos(data.photos),
        assessment:choose(data.assessment,['same','new','unknown','acknowledge'] as const,'身份核对结论')};
}

export function relistPiece(value:unknown) {
    const data=object(value);
    return {id:id(data.id),item:id(data.item),seal:id(data.seal),policy:id(data.policy),
        destination:id(data.destination),label:data.label===undefined?undefined:text(data.label,'转售标签',80),
        material:data.material===undefined?undefined:material(data.material),
        appearance:data.appearance===undefined?undefined:text(data.appearance,'转售外观',180),
        weightMg:data.weightMg===undefined?undefined:mg(data.weightMg),photos:photos(data.photos)};
}

export function piece(value:unknown) {
    const data=object(value);
    return {id:id(data.id),label:text(data.label,'送检标签',80),material:material(data.material),
        weightMg:mg(data.weightMg),appearance:text(data.appearance,'外观文字',180)};
}

export function finding(value:unknown) {
    const data=object(value);
    return {check:check(data.check),outcome:choose(data.outcome,['pass','fail','uncertain'] as const,'检查结果'),
        result:text(data.result,'检查依据',500),photos:photos(data.photos)};
}

export function lab(data:Input):Lab {
    return {id:id(data.id),group:id(data.group),materials:list(data.materials,material,1,5,'机构材料'),
        checks:list(data.checks,check,1,4,'检查项'),
        limit:integer(data.limit,'机构容量',1,200),
        windows:list(data.windows,value=>{
            const row=object(value);
            return {start:minute(row.start),end:minute(row.end)};
        },1,180,'营业窗口'),
        excludedMerchants:list(data.excludedMerchants??[],id,0,100,'须回避商家')};
}

export function policy(data:Input):Policy {
    return {id:id(data.id),required:list(data.required,check,3,4,'必检项'),
        toleranceMg:integer(data.toleranceMg,'重量差',0,500),
        evidencePerFinding:integer(data.evidencePerFinding,'报告影像数',1,6),
        deadlineMinutes:integer(data.deadlineMinutes,'检查时限',1,1440)};
}

export function queryNumber(value:string|null,name:string,fallback:number,min:number,max:number) {
    if (value===null) {
        return fallback;
    }
    if (!/^\d+$/.test(value)) {
        invalid('query_number',name+'必须为整数');
    }
    return integer(Number(value),name,min,max);
}

export type Role = 'merchant' | 'desk' | 'lab' | 'carrier';
export type Material = 'jade' | 'crystal' | 'pearl' | 'gold' | 'silver';
export type Check = 'identity' | 'material' | 'weight' | 'appearance';
export type ItemStatus = 'expected' | 'received' | 'assigned' | 'inspected' | 'certified' | 'held' | 'shipped'
    | 'delivered' | 'buyer_return' | 'resold' | 'returned';
export interface Actor { role: Role; id: string }
export interface Window { start: number; end: number }
export interface Policy {
    id: string;
    required: Check[];
    toleranceMg: number;
    evidencePerFinding: number;
    deadlineMinutes: number;
}
export interface Merchant { id: string; name: string; allowed: Material[] }
export interface Lab {
    id: string;
    group: string;
    materials: Material[];
    checks: Check[];
    windows: Window[];
    limit: number;
    excludedMerchants: string[];
}
export interface Declared {
    id: string;
    label: string;
    material: Material;
    weightMg: number;
    appearance: string;
}
export interface Order {
    id: string;
    merchant: string;
    destination: string;
    policy: Policy;
    items: string[];
    openedAt: number;
    resaleOf?: string;
    returnRef?: string;
}
export interface Photo { id: string; digest: string; caption: string }
export interface Intake {
    seal: string;
    label: string;
    weightMg: number;
    appearance: string;
    photos: Photo[];
    at: number;
    by: string;
}
export interface Handoff {
    from: string;
    to: string;
    seal: string;
    photos: Photo[];
    by: string;
    at: number;
    purpose: 'received' | 'submitted' | 'lab_return' | 'released' | 'return' | 'carrier_return' | 'abort_return' | 'delivered' | 'buyer_return';
}
export interface Item {
    definition: Declared;
    order: string;
    status: ItemStatus;
    revision: number;
    intake?: Intake;
    custodian?: string;
    transfers: Handoff[];
    assignments: string[];
    reports: string[];
    certificate?: string;
    issue?: string;
    originOrder?: string;
    originItem?: string;
    resaleReturn?: string;
    identity?: 'continued' | 'fresh';
}
export interface Assignment {
    id: string;
    item: string;
    lab: string;
    openedAt: number;
    due: number;
    state: 'created' | 'working' | 'completed' | 'cancelled';
    reported?: string;
    closedAt?: number;
}
export interface Finding {
    check: Check;
    outcome: 'pass' | 'fail' | 'uncertain';
    result: string;
    photos: Photo[];
}
export interface Report {
    id: string;
    item: string;
    assignment: string;
    lab: string;
    seal: string;
    measuredMg: number;
    identifiedMaterial: Material;
    findings: Finding[];
    at: number;
    conforms: boolean;
    reasons: string[];
}
export interface Certificate {
    id: string;
    item: string;
    order: string;
    serial: string;
    report: string;
    policy: string;
    material: Material;
    weightMg: number;
    evidenceDigest: string;
    issuedAt: number;
    issuedBy: string;
    revokedAt?: number;
    revokeReason?: string;
}
export interface Waybill {
    id: string;
    carrier: string;
    items: string[];
    certificates: string[];
    seals: string[];
    destination: string;
    at: number;
    acceptedAt?: number;
    acceptedBy?: string;
    rejectedAt?: number;
    rejection?: string;
}
export interface Hold {
    id: string;
    item: string;
    openedAt: number;
    reason: string;
    openedBy: string;
    resolvedAt?: number;
    resolution?: string;
}
export interface Incident {
    id: string;
    item: string;
    assignment: string;
    observedAt: number;
    by: string;
    category: 'label' | 'seal' | 'damage' | 'facility';
    reason: string;
    photos: Photo[];
    state: 'reported' | 'returned' | 'closed';
    returnedAt?: number;
    closedAt?: number;
    resolution?: string;
}
export interface InventoryCheck {
    id: string;
    at: number;
    by: string;
    expected: string[];
    scans: {seal:string; item?:string; photos:Photo[]}[];
    missing: string[];
    unexpected: string[];
    marked: string[];
}
export interface DeliveryReceipt {
    id: string;
    waybill: string;
    carrier: string;
    recipient: string;
    at: number;
    items: {item:string; seal:string; certificate:string}[];
}
export interface BuyerReturn {
    id:string;
    revision:number;
    order:string;
    receipt:string;
    waybill:string;
    deliveryItem:{item:string; seal:string; certificate:string};
    buyer:string;
    reason:string;
    openedAt:number;
    openedBy:string;
    state:'announced'|'received'|'matched'|'requalify'|'quarantined'|'relisted'|'declined';
    identity:'pending'|'same'|'new'|'unknown';
    intake?:{seal:string; label:string; appearance:string; weightMg:number; photos:Photo[]; by:string; at:number};
    matchedAt?:number;
    matchedBy?:string;
    quarantineAt?:number;
    quarantineReason?:string;
    requalifyAt?:number;
    relistedAt?:number;
    relistedBy?:string;
    resaleOrder?:string;
    relistCertificate?:string;
    relistReport?:string;
    note?:string;
}
export interface Resale {
    id:string;
    order:string;
    merchant:string;
    items:string[];
    buyerReturn:string;
    openedAt:number;
    closedAt?:number;
}
export interface State {
    policies: Record<string, Policy>;
    merchants: Record<string, Merchant>;
    labs: Record<string, Lab>;
    orders: Record<string, Order>;
    items: Record<string, Item>;
    assignments: Record<string, Assignment>;
    reports: Record<string, Report>;
    certificates: Record<string, Certificate>;
    waybills: Record<string, Waybill>;
    holds: Record<string, Hold>;
    seals: Record<string, string>;
    incidents: Record<string, Incident>;
    inventory: Record<string, InventoryCheck>;
    deliveries: Record<string, DeliveryReceipt>;
    buyerReturns: Record<string, BuyerReturn>;
    returns: Record<string, import('./orders/returns.js').ReturnNotice>;
    briefings: Record<string, import('./orders/briefing.js').Briefing>;

}
export const checks: Check[] = ['identity','material','weight','appearance'];
export const materials: Material[] = ['jade','crystal','pearl','gold','silver'];

export function initial(): State {
    return {policies:{},merchants:{},labs:{},orders:{},items:{},assignments:{},
        reports:{},certificates:{},waybills:{},holds:{},seals:{},incidents:{},inventory:{},deliveries:{},
        buyerReturns:{},returns:{},briefings:{}};
}

export class DeskError extends Error {
    constructor(readonly status:number, readonly code:string, message:string) {
        super(message);
    }
}

export function invalid(code:string,message:string):never {
    throw new DeskError(422,code,message);
}

export function conflict(code:string,message:string):never {
    throw new DeskError(409,code,message);
}

export function forbid(message:string):never {
    throw new DeskError(403,'forbidden',message);
}

export function notFound(kind:string,id:string):never {
    throw new DeskError(404,'missing_'+kind,'找不到对应资料 '+id);
}

export function find<T>(map:Record<string,T>, id:string, kind:string):T {
    return Object.hasOwn(map,id) ? map[id] : notFound(kind,id);
}

export function save<T>(map:Record<string,T>,id:string,value:T):T {
    if (Object.hasOwn(map,id)) {
        conflict('existing_id','编号已经使用：'+id);
    }
    map[id]=value;
    return value;
}

export function assertVersion(actual:number,expected:number) {
    if (actual!==expected) {
        conflict('stale_version','物件已更新，请重新读取进度');
    }
}

export function distinct<T>(rows:T[],code:string,text:string):T[] {
    if (new Set(rows).size!==rows.length) {
        invalid(code,text);
    }
    return rows;
}

export function within(window:Window,at:number) {
    return window.start<=at && at<window.end;
}

export function compare(a:string,b:string){ return a<b?-1:a>b?1:0; }

export interface Clock { now():number }
export const runtimeClock:Clock={now:()=>Math.floor(Date.now()/60000)};

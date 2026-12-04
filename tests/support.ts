import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { TestContext } from 'node:test';
import { inspectionServer } from '../src/http/server.js';
import type { Role } from '../src/model.js';

export const today=Date.parse('2026-12-12T02:00:00Z')/60000;
export const checks=['identity','material','weight','appearance'];
export const photo=(id:string)=>({id,digest:createHash('sha256').update(id).digest('hex'),caption:'取样角度 '+id});
export const labs={group:'g1',materials:['jade'],checks,limit:1,windows:[{start:today,end:today+900}]};
export const rule={id:'std',required:checks,toleranceMg:20,deadlineMinutes:30,evidencePerFinding:1};
export const object=(id:string,extra={})=>({id,label:'tag-'+id,material:'jade',appearance:'浅白椭圆',weightMg:8200,...extra});
export const intake=(id:string,extra={})=>({expected:1,label:'tag-'+id,appearance:'浅白椭圆',weightMg:8198,seal:'seal-'+id,
    photos:[photo(id+'-a'),photo(id+'-b')],...extra});
export const findings=(omit?:string)=>checks.filter(value=>value!==omit).map(check=>({
    check,outcome:'pass',result:'独立观察确认',photos:[photo('finding-'+check)],
}));

const staff:Record<Role,string>={desk:'desk',merchant:'seller',lab:'lab-a',carrier:'truck'};
type Settings={role?:Role;actor?:string;key?:string;expect?:number};

export async function system(t:TestContext) {
    const root=await mkdtemp(join(tmpdir(),'inspection-test-'));
    const file=join(root,'desk.sqlite3');
    let current=today;
    let serial=0;
    const open=new Set<Server>();
    async function start(){
        const server=inspectionServer(file,{now:()=>current});
        open.add(server);
        server.listen(0,'127.0.0.1');
        await once(server,'listening');
        const address=server.address();
        assert.ok(address&&typeof address!=='string');
        return {server,base:'http://127.0.0.1:'+address.port};
    }
    async function stop(server:Server) {
        if (server.listening) {
            server.closeAllConnections();
            await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
        }
        open.delete(server);
    }
    let active=await start();
    t.after(async()=>{
        await Promise.all([...open].map(stop));
        await rm(root,{recursive:true,force:true});
    });
    const call=async (target:string,body?:unknown,config:Settings={},base=active.base)=>{
        const role=config.role??'desk';
        const response=await fetch(base+target,{method:body===undefined?'GET':'POST',
            body:body===undefined?undefined:JSON.stringify(body),
            headers:{'content-type':'application/json','x-inspection-role':role,'x-inspection-user':config.actor??staff[role],
                'idempotency-key':config.key??'request-'+ ++serial}});
        const data=await response.json();
        if(config.expect!==undefined) {
            assert.equal(response.status,config.expect,JSON.stringify(data));
        }
        return {status:response.status,...data};
    };
    const doIt=async (target:string,body:unknown,settings:Settings={})=>
        (await call(target,body,{...settings,expect:200})).result;
    const query=async (target:string,settings:Settings={})=>
        (await call(target,undefined,{...settings,expect:200})).result;
    return {
        call,doIt,query,file,
        set(value:number){current=value;},
        passed(){return current;},
        other:start,
        base:()=>active.base,
        async restart(){await stop(active.server);active=await start();},
        actual:(target:string,options?:RequestInit)=>fetch(active.base+target,options),
        async defaults(settings:{second?:boolean;limit?:number;excluded?:string[]}={}) {
            await doIt('/merchants',{id:'seller',allowed:['jade'],name:'甲铺'});
            await doIt('/merchants',{id:'second',allowed:['jade','pearl'],name:'乙铺'});
            await doIt('/policies',rule);
            await doIt('/labs',{...labs,id:'lab-a',limit:settings.limit??1,excludedMerchants:settings.excluded??[]});
            if (settings.second) {
                await doIt('/labs',{...labs,id:'lab-b',group:'g2'});
            }
        },
        async order(ids:string[],configuration:{id?:string;role?:Settings;destination?:string}={}) {
            return doIt('/orders',{id:configuration.id??'sale',destination:configuration.destination??'buyer',policy:'std',
                items:ids.map(id=>object(id))},{role:'merchant',...configuration.role});
        },
        async receive(id:string) {
            return doIt('/items/'+id+'/receive',intake(id));
        },
        async assign(id:string,expected=2) {
            return doIt('/items/'+id+'/assign',{id:'lab-'+id,expected});
        },
        async submit(id:string,expected=3) {
            return doIt('/assignments/lab-'+id+'/sample',{expected,seal:'seal-'+id,photos:[photo('out-'+id)]});
        },
        async report(id:string,extra={},actor='lab-a') {
            return doIt('/assignments/lab-'+id+'/report',{id:'report-'+id,expected:4,seal:'seal-'+id,measuredMg:8201,
                identifiedMaterial:'jade',findings:findings(),...extra},{role:'lab',actor});
        },
        async back(id:string,expected=5,actor='lab-a') {
            return doIt('/assignments/lab-'+id+'/return',{expected,seal:'seal-'+id,photos:[photo('back-'+id)]},{role:'lab',actor});
        },
        async certify(id:string,expected=6) {
            return doIt('/items/'+id+'/certificate',{id:'cert-'+id,report:'report-'+id,expected});
        },
        piece:(id:string,expected=7)=>({item:id,seal:'seal-'+id,expected,photos:[photo('ship-'+id)]}),
        async ready(id:string) {
            await doIt('/items/'+id+'/receive',intake(id));
            await doIt('/items/'+id+'/assign',{id:'lab-'+id,expected:2});
            await doIt('/assignments/lab-'+id+'/sample',{expected:3,seal:'seal-'+id,photos:[photo('out-'+id)]});
            await doIt('/assignments/lab-'+id+'/report',{id:'report-'+id,expected:4,seal:'seal-'+id,measuredMg:8201,
                identifiedMaterial:'jade',findings:findings()},{role:'lab'});
            await doIt('/assignments/lab-'+id+'/return',{expected:5,seal:'seal-'+id,photos:[photo('back-'+id)]},{role:'lab'});
            return doIt('/items/'+id+'/certificate',{id:'cert-'+id,report:'report-'+id,expected:6});
        },
    };
}

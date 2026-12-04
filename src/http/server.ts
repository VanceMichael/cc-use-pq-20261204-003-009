import { createServer,type IncomingMessage,type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { DeskError,forbid,notFound,runtimeClock,type Clock } from '../model.js';
import { Journal,fingerprint } from '../store/journal.js';
import { routes } from './routes.js';
import * as f from './fields.js';

const MAX_BODY=256*1024;

async function receive(request:IncomingMessage) {
    if (!/^application\/json(?:;|$)/i.test(request.headers['content-type']??'')) {
        request.resume();
        throw new DeskError(415,'media_type','需要提交 JSON 数据');
    }
    const parts:Buffer[]=[];
    let size=0;
    for await(const chunk of request) {
        const next=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
        size+=next.length;
        if (size<=MAX_BODY) {
            parts.push(next);
        }
    }
    if (size>MAX_BODY) {
        throw new DeskError(413,'large_request','请求过大');
    }
    let parsed:unknown;
    try {
        parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));
    } catch {
        throw new DeskError(400,'bad_json','JSON 数据无法读取');
    }
    return f.object(parsed);
}

function send(response:ServerResponse,status:number,result:unknown) {
    const payload=JSON.stringify(result);
    response.writeHead(status,{'content-type':'application/json; charset=utf-8',
        'content-length':Buffer.byteLength(payload),'cache-control':'no-store'});
    response.end(payload);
}

function decode(value:string|undefined) {
    if (!value) {
        return '';
    }
    try {
        return f.id(decodeURIComponent(value));
    } catch (error) {
        if (error instanceof URIError) {
            throw new DeskError(400,'bad_path','路径无法解码');
        }
        throw error;
    }
}

export function inspectionServer(file:string,clock:Clock=runtimeClock,onError?:(error:unknown)=>void) {
    const db=new Journal(file);
    const server=createServer({requestTimeout:15000,headersTimeout:10000},async (req,res)=>{
        try {
            const url=new URL(req.url??'/','http://127.0.0.1');
            if (req.method==='GET'&&['/','/health','/healthz'].includes(url.pathname)) {
                send(res,200,{ok:true,version:db.get(()=>null).version});
                return;
            }
            if (req.headers.origin) {
                forbid('只接收本机可信业务调用');
            }
            if (req.method!=='GET'&&req.method!=='POST') {
                throw new DeskError(405,'method','只接受 GET 与 POST');
            }
            const actor=f.actor(req.headers);
            const now=clock.now();
            for (const route of routes) {
                const match=req.method===route.method&&url.pathname.match(route.pattern);
                if (!match) {
                    continue;
                }
                if (!route.roles.includes(actor.role)) {
                    forbid('该岗位没有此办理权限');
                }
                const key=decode(match[1]);
                const context={actor,key,now,query:url.searchParams,db};
                if (route.method==='GET') {
                    send(res,200,db.get(state=>route.run({...context,state,data:{}})));
                    return;
                }
                const client=f.id(req.headers['idempotency-key']);
                const data=await receive(req);
                const subject=key||(data.id===undefined?'desk':f.id(data.id));
                const digest=fingerprint({operation:route.name,key,data});
                const result=db.transact({actor,key:client,operation:route.name,subject,digest,at:now},
                    state=>route.run({...context,state,data}));
                send(res,200,result);
                return;
            }
            notFound('route',url.pathname);
        } catch(error) {
            if (res.destroyed||res.headersSent) {
                return;
            }
            if (error instanceof DeskError) {
                send(res,error.status,{code:error.code,message:error.message});
            } else {
                onError?.(error);
                const busy=(error as {errcode?:number}).errcode===5;
                send(res,busy?503:500,{code:busy?'busy':'internal_error',message:'业务暂不可办理，可保留请求编号'});
            }
        }
    });
    server.once('close',()=>db.close());
    return server;
}

if (process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url) {
    const port=f.integer(Number(process.env.PORT??3000),'端口',1,65535);
    const db=process.env.INSPECTION_DB??'var/inspection.sqlite3';
    inspectionServer(db,runtimeClock,error=>console.error(error)).listen(port,'127.0.0.1',()=>{
        console.log('质检办理台监听本机端口 '+port);
    });
}

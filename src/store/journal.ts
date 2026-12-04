import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { conflict,initial,type Actor,type State } from '../model.js';

function stable(value:unknown):unknown {
    if (Array.isArray(value)) {
        return value.map(stable);
    }
    if (value&&typeof value==='object') {
        return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0)
            .map(([name,entry])=>[name,stable(entry)]));
    }
    return value;
}

export function fingerprint(value:unknown) {
    return createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
}

export interface Metadata {
    actor:Actor;
    key:string;
    subject:string;
    operation:string;
    digest:string;
    at:number;
}

interface Head {
    version:number;
    json:string;
    digest:string;
}

interface Entry {
    version:number;
    actor:string;
    role:string;
    subject:string;
    operation:string;
    at:number;
    request_digest:string;
    result:string;
    change_set:string;
    prior_hash:string;
    event_hash:string;
}

type Key=keyof State;
type Changes=Partial<Record<Key,Record<string,unknown>>>;

function diff(old:State,next:State) {
    const result:Changes={};
    for (const name of Object.keys(next) as Key[]) {
        const before=old[name] as Record<string,unknown>;
        const after=next[name] as Record<string,unknown>;
        const records:Record<string,unknown>={};
        for (const [key,value] of Object.entries(after)) {
            if (!Object.hasOwn(before,key)||fingerprint(before[key])!==fingerprint(value)) {
                records[key]=value;
            }
        }
        if (Object.keys(records).length) {
            result[name]=records;
        }
    }
    return result;
}

function apply(state:State,updates:Changes) {
    for (const [name,records] of Object.entries(updates)) {
        if (!Object.hasOwn(state,name)) {
            throw new Error('事务历史有不支持的类型');
        }
        Object.assign(state[name as Key],records);
    }
}

export class Journal {
    private readonly sql:DatabaseSync;

    constructor(file:string) {
        if (file!==':memory:') {
            mkdirSync(dirname(file),{recursive:true,mode:0o700});
        }
        this.sql=new DatabaseSync(file);
        this.sql.exec(`
          PRAGMA busy_timeout = 2000;
          PRAGMA journal_mode = WAL;
          PRAGMA synchronous = FULL;
          CREATE TABLE IF NOT EXISTS head (
            singleton INTEGER PRIMARY KEY CHECK(singleton=1),
            version INTEGER NOT NULL,
            json TEXT NOT NULL,
            digest TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS actions (
            version INTEGER PRIMARY KEY,
            actor TEXT NOT NULL,
            role TEXT NOT NULL,
            client_key TEXT NOT NULL,
            subject TEXT NOT NULL,
            operation TEXT NOT NULL,
            at INTEGER NOT NULL,
            request_digest TEXT NOT NULL,
            result TEXT NOT NULL,
            change_set TEXT NOT NULL,
            prior_hash TEXT NOT NULL,
            event_hash TEXT NOT NULL,
            UNIQUE (actor,role,client_key)
          );
          CREATE INDEX IF NOT EXISTS action_subject ON actions(subject,version);
        `);
        const state=initial();
        this.sql.prepare('INSERT OR IGNORE INTO head VALUES(1,0,?,?)')
            .run(JSON.stringify(state),fingerprint(state));
        this.current();
    }

    private current(){
        const row=this.sql.prepare('SELECT version,json,digest FROM head WHERE singleton=1').get() as unknown as Head;
        const state=JSON.parse(row.json) as State;
        if (row.digest!==fingerprint(state)) {
            throw new Error('当前业务快照校验失败');
        }
        return {version:row.version,state,digest:row.digest};
    }

    get<T>(query:(state:State)=>T) {
        const record=this.current();
        return {result:query(record.state),version:record.version};
    }

    transact<T>(meta:Metadata,action:(state:State)=>T) {
        this.sql.exec('BEGIN IMMEDIATE');
        try {
            const prior=this.sql.prepare('SELECT version,result,request_digest FROM actions WHERE actor=? AND role=? AND client_key=?')
                .get(meta.actor.id,meta.actor.role,meta.key);
            if (prior) {
                if (prior.request_digest!==meta.digest) {
                    conflict('same_key_different_request','请求编号已指向不同操作');
                }
                this.sql.exec('COMMIT');
                return {result:JSON.parse(String(prior.result)) as T,version:prior.version,replayed:true};
            }
            const current=this.current();
            const next=structuredClone(current.state);
            const result=action(next);
            const version=current.version+1;
            const previous=this.sql.prepare('SELECT event_hash FROM actions WHERE version=?').get(current.version);
            if (current.version&&typeof previous?.event_hash!=='string') {
                throw new Error('缺少上一条已确认的事务');
            }
            const priorHash=String(previous?.event_hash??'');
            const changeSet=diff(current.state,next);
            const entry={version,actor:meta.actor.id,role:meta.actor.role,key:meta.key,subject:meta.subject,
                operation:meta.operation,at:meta.at,digest:meta.digest,result,changeSet,priorHash};
            this.sql.prepare('INSERT INTO actions VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(
                version,entry.actor,entry.role,entry.key,entry.subject,entry.operation,entry.at,entry.digest,
                JSON.stringify(result),JSON.stringify(changeSet),priorHash,fingerprint(entry));
            this.sql.prepare('UPDATE head SET version=?,json=?,digest=? WHERE singleton=1')
                .run(version,JSON.stringify(next),fingerprint(next));
            this.sql.exec('COMMIT');
            return {result,version,replayed:false};
        } catch(error) {
            this.sql.exec('ROLLBACK');
            throw error;
        }
    }

    activity(subject:string|undefined,after:number,limit:number) {
        const columns='version,actor,role,subject,operation,at';
        const rows=subject
            ? this.sql.prepare('SELECT '+columns+' FROM actions WHERE subject=? AND version>? ORDER BY version LIMIT ?')
                .all(subject,after,limit+1)
            : this.sql.prepare('SELECT '+columns+' FROM actions WHERE version>? ORDER BY version LIMIT ?')
                .all(after,limit+1);
        return {events:rows.slice(0,limit),next:rows.length>limit?rows[limit-1].version:null};
    }

    check() {
        this.sql.exec('BEGIN');
        try {
            const head=this.current();
            const rows=this.sql.prepare('SELECT * FROM actions ORDER BY version').all() as unknown as (Entry & {client_key:string})[];
            let known=0;
            let previous='';
            const state=initial();
            for (const row of rows) {
                const changes=JSON.parse(row.change_set) as Changes;
                const result=JSON.parse(row.result);
                const body={version:row.version,actor:row.actor,role:row.role,key:row.client_key,
                    subject:row.subject,operation:row.operation,at:row.at,digest:row.request_digest,
                    result,changeSet:changes,priorHash:row.prior_hash};
                if (row.version!==known+1||row.prior_hash!==previous||row.event_hash!==fingerprint(body)) {
                    throw new Error('事务历史校验失败');
                }
                apply(state,changes);
                previous=row.event_hash;
                known=row.version;
            }
            if (head.version!==known||head.digest!==fingerprint(state)) {
                throw new Error('历史与业务快照不一致');
            }
            this.sql.exec('COMMIT');
            return {version:known,ok:true,eventHash:previous};
        } catch(error) {
            this.sql.exec('ROLLBACK');
            throw error;
        }
    }

    close() { this.sql.close(); }
}
